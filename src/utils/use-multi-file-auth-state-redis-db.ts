import { CacheService } from '@api/services/cache.service';
import { Logger } from '@config/logger.config';
import { createMessageSecretStore, MESSAGE_SECRET_CATEGORY } from '@utils/auth-message-secret-store';
import { boundedAuthOperations, requireValidCredentials, serializeAuthWrites } from '@utils/auth-state-durability';
import { AuthenticationCreds, AuthenticationState, initAuthCreds, proto, SignalDataTypeMap } from 'baileys';

export async function useMultiFileAuthStateRedisDb(
  instanceName: string,
  cache: CacheService,
): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  removeCreds: () => Promise<void>;
}> {
  const logger = new Logger('useMultiFileAuthStateRedisDb');
  const messageSecrets = createMessageSecretStore({
    read: (field) => cache.hGetStrict(instanceName, field),
    write: (field, value) => cache.hSetStrict(instanceName, field, value),
    remove: (field) => cache.hDeleteStrict(instanceName, field),
    fields: (prefix) => cache.hFields(instanceName, prefix),
  });

  const serialize = serializeAuthWrites();
  const writeData = async (data: any, key: string) => cache.hSetStrict(instanceName, key, data);
  const readData = async (key: string) => cache.hGetStrict(instanceName, key);
  const removeData = async (key: string) => cache.hDeleteStrict(instanceName, key);

  async function removeCreds(): Promise<void> {
    await serialize(async () => {
      try {
        await cache.deleteStrict(instanceName);
      } catch {
        throw new Error('Auth credential removal failed');
      }
      logger.warn({ action: 'redis.delete', instanceName });
    });
  }

  const storedCreds = await readData('creds');
  const creds: AuthenticationCreds = storedCreds === null ? initAuthCreds() : requireValidCredentials(storedCreds);

  return {
    state: {
      creds,
      keys: {
        ...{ listIds: (type: string) => messageSecrets.listIds(type) },
        get: async (type, ids: string[]) => {
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-ignore
          const data: { [_: string]: SignalDataTypeMap[type] } = {};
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
        set: async (data: any) => {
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
