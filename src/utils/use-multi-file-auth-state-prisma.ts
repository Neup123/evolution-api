import { prismaRepository } from '@api/server.module';
import { CacheService } from '@api/services/cache.service';
import { CacheConf, configService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { INSTANCE_DIR } from '@config/path.config';
import {
  createFileMessageSecretStore,
  createMessageSecretStore,
  MESSAGE_SECRET_CATEGORY,
} from '@utils/auth-message-secret-store';
import {
  atomicAuthWrite,
  boundedAuthOperations,
  decodeStoredCredentials,
  readAuthFile,
  serializeAuthWrites,
} from '@utils/auth-state-durability';
import { AuthenticationState, BufferJSON, initAuthCreds, WAProto as proto } from 'baileys';
import fs from 'fs/promises';
import path from 'path';

const fixFileName = (file: string): string | undefined => {
  if (!file) {
    return undefined;
  }
  const replacedSlash = file.replace(/\//g, '__');
  const replacedColon = replacedSlash.replace(/:/g, '-');
  return replacedColon;
};

export async function keyExists(sessionId: string): Promise<any> {
  try {
    const key = await prismaRepository.session.findUnique({ where: { sessionId: sessionId } });
    return !!key;
  } catch {
    return false;
  }
}

export async function saveKey(sessionId: string, keyJson: any): Promise<any> {
  const exists = await keyExists(sessionId);
  try {
    if (!exists)
      return await prismaRepository.session.create({
        data: {
          sessionId: sessionId,
          creds: JSON.stringify(keyJson),
        },
      });
    await prismaRepository.session.update({
      where: { sessionId: sessionId },
      data: { creds: JSON.stringify(keyJson) },
    });
  } catch {
    return null;
  }
}

export async function getAuthKey(sessionId: string): Promise<any> {
  try {
    const register = await keyExists(sessionId);
    if (!register) return null;
    const auth = await prismaRepository.session.findUnique({ where: { sessionId: sessionId } });
    return JSON.parse(auth?.creds);
  } catch {
    return null;
  }
}

async function deleteAuthKey(sessionId: string): Promise<any> {
  try {
    const register = await keyExists(sessionId);
    if (!register) return;
    await prismaRepository.session.delete({ where: { sessionId: sessionId } });
  } catch {
    return;
  }
}

async function fileExists(file: string): Promise<any> {
  try {
    const stat = await fs.stat(file);
    if (stat.isFile()) return true;
  } catch {
    return;
  }
}

const logger = new Logger('useMultiFileAuthStatePrisma');

export default async function useMultiFileAuthStatePrisma(
  sessionId: string,
  cache: CacheService,
): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  removeCreds: () => Promise<void>;
}> {
  const localFolder = path.join(INSTANCE_DIR, sessionId);
  const localFile = (key: string) => path.join(localFolder, fixFileName(key) + '.json');
  await fs.mkdir(localFolder, { recursive: true });
  const messageSecrets = configService.get<CacheConf>('CACHE').REDIS.ENABLED
    ? createMessageSecretStore({
        read: (field) => cache.hGetStrict(sessionId, field),
        write: (field, value) => cache.hSetStrict(sessionId, field, value),
        remove: (field) => cache.hDeleteStrict(sessionId, field),
        fields: (prefix) => cache.hFields(sessionId, prefix),
      })
    : createFileMessageSecretStore(localFolder, {
        encode: (value) => JSON.stringify(value, BufferJSON.replacer),
        decode: (value) => JSON.parse(value, BufferJSON.reviver),
      });

  const decode = (text: string) => JSON.parse(text, BufferJSON.reviver);
  const serialize = serializeAuthWrites();
  const redis = configService.get<CacheConf>('CACHE').REDIS.ENABLED;

  async function writeData(data: any, key: string): Promise<void> {
    const dataString = JSON.stringify(data, BufferJSON.replacer);
    if (key !== 'creds') {
      if (redis) await cache.hSetStrict(sessionId, key, data);
      else await atomicAuthWrite(localFile(key), dataString);
      return;
    }
    const wrapped = JSON.stringify(dataString);
    try {
      await prismaRepository.session.upsert({
        where: { sessionId },
        create: { sessionId, creds: wrapped },
        update: { creds: wrapped },
      });
    } catch {
      throw new Error('Auth credential persistence failed');
    }
  }

  async function readData(key: string): Promise<any> {
    if (key !== 'creds') return redis ? cache.hGetStrict(sessionId, key) : readAuthFile(localFile(key), decode);
    let row;
    try {
      row = await prismaRepository.session.findUnique({ where: { sessionId } });
    } catch {
      throw new Error('Auth credential storage unavailable');
    }
    return row ? decodeStoredCredentials(row.creds, decode) : null;
  }

  async function removeData(key: string): Promise<void> {
    if (key === 'creds') throw new Error('Use explicit credential removal');
    if (redis) await cache.hDeleteStrict(sessionId, key);
    else await fs.rm(localFile(key), { force: true });
  }

  async function removeCreds(): Promise<any> {
    const cacheConfig = configService.get<CacheConf>('CACHE');

    // Redis
    try {
      if (cacheConfig.REDIS.ENABLED) {
        await cache.delete(sessionId);
        logger.info({ action: 'redis.delete', sessionId });

        return;
      }
    } catch (err) {
      logger.warn({ action: 'redis.delete', sessionId, err });
    }

    // New message secrets follow the lifetime of the auth instance.
    if (!cacheConfig.REDIS.ENABLED) {
      for await (const id of messageSecrets.listIds(MESSAGE_SECRET_CATEGORY)) {
        await messageSecrets.set(id, null);
      }
    }
    logger.info({ action: 'auth.key.delete', sessionId });

    await deleteAuthKey(sessionId);
  }

  let creds = await readData('creds');
  if (!creds) {
    creds = initAuthCreds();
    await writeData(creds, 'creds');
  }

  return {
    state: {
      creds,
      keys: {
        ...{ listIds: (type: string) => messageSecrets.listIds(type) },
        get: async (type, ids) => {
          const data = {};
          await boundedAuthOperations(
            ids.map((id) => async () => {
              let value =
                String(type) === MESSAGE_SECRET_CATEGORY
                  ? await messageSecrets.get(id)
                  : await readData(`${type}-${id}`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.create(value);
              }

              data[id] = value;
            }),
          );
          return data;
        },
        set: async (data) => {
          const tasks: Array<() => Promise<unknown>> = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;

              tasks.push(() =>
                category === MESSAGE_SECRET_CATEGORY
                  ? messageSecrets.set(id, value)
                  : value == null
                    ? removeData(key)
                    : writeData(value, key),
              );
            }
          }
          await boundedAuthOperations(tasks);
        },
      },
    },
    saveCreds: () => serialize(() => writeData(creds, 'creds')),

    removeCreds,
  };
}
