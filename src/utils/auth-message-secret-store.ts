import { createHash, randomUUID } from 'node:crypto';
import { mkdir, opendir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const MESSAGE_SECRET_CATEGORY = 'message-secret';
const PREFIX = MESSAGE_SECRET_CATEGORY + '-';
type FieldBackend = {
  read(field: string): Promise<any>;
  write(field: string, value: any): Promise<unknown>;
  remove(field: string): Promise<unknown>;
  fields(prefix: string): AsyncIterable<string>;
};
type RecordBackend = Omit<FieldBackend, 'fields'>;
export type SecretStore = {
  get(id: string): Promise<any>;
  set(id: string, value: any): Promise<void>;
  listIds(type: string): AsyncIterable<string>;
};

// Baileys 7.2 escapes reserved characters before composing the ID. Keep
// its exact spelling; never decode % sequences or normalize PN/LID aliases.
export function messageSecretField(id: string): string {
  if (
    typeof id !== 'string' ||
    !id ||
    /[\\/:<>"|?*]/.test(id) ||
    Array.from(id).some((character) => character.charCodeAt(0) < 32) ||
    id.split('_').length !== 3 ||
    id.split('_').some((part) => !part)
  ) {
    throw new Error('Invalid message-secret record ID');
  }
  return PREFIX + id;
}
export function messageSecretId(field: string): string | undefined {
  if (!field.startsWith(PREFIX)) return undefined;
  const id = field.slice(PREFIX.length);
  try {
    return messageSecretField(id) === field ? id : undefined;
  } catch {
    return undefined;
  }
}

function storageFailure(operation: string): Error {
  // Do not retain the raw backend error: it can contain a Redis command,
  // file name, HTTP payload, or crypto material.
  return new Error(`Message-secret storage ${operation} failed`);
}

export function createMessageSecretStore(backend: FieldBackend): SecretStore {
  return {
    async get(id) {
      const field = messageSecretField(id);
      try {
        return await backend.read(field);
      } catch {
        throw storageFailure('read');
      }
    },
    async set(id, value) {
      const field = messageSecretField(id);
      try {
        if (value == null) await backend.remove(field);
        else await backend.write(field, value);
      } catch {
        throw storageFailure(value == null ? 'delete' : 'write');
      }
    },
    async *listIds(type) {
      if (type !== MESSAGE_SECRET_CATEGORY)
        throw new Error('Only message-secret enumeration is supported by this adapter');
      try {
        for await (const field of backend.fields(PREFIX)) {
          const id = messageSecretId(field);
          if (id) yield id;
        }
      } catch {
        throw storageFailure('enumeration');
      }
    },
  };
}

export function createFileMessageSecretStore(
  directory: string,
  codec: { encode(value: any): string; decode(value: string): any },
): SecretStore {
  const filename = (field: string) => join(directory, field + '.json');
  return createMessageSecretStore({
    async read(field) {
      try {
        return codec.decode(await readFile(filename(field), 'utf8'));
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(field, value) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const target = filename(field);
      const temporary = join(directory, `.message-secret-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, codec.encode(value), { mode: 0o600, flag: 'wx' });
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    },
    async remove(field) {
      await rm(filename(field), { force: true });
    },
    async *fields(prefix) {
      let dir;
      try {
        dir = await opendir(directory);
      } catch (error) {
        if (error?.code === 'ENOENT') return;
        throw error;
      }
      for await (const entry of dir) {
        if (entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith('.json')) {
          yield entry.name.slice(0, -5);
        }
      }
    },
  });
}

// The remote file provider exposes only read/write/delete by key, not list.
// Use 16 bounded-prefix index shards, with index-before-record writes and
// record-before-index deletion. A failed operation may leave a stale ID but
// never a newly written unindexed record. Single socket/writer per instance
// is required; this is not a distributed lock.
const SHARDS = '0123456789abcdef';
const indexKey = (shard: string) => `message-secret-index-v1-${shard}`;
const recordKey = (field: string) => `message-secret-record-v1-${Buffer.from(field).toString('base64url')}`;
const shardOf = (field: string) => createHash('sha256').update(field).digest('hex')[0];

export function createIndexedProviderMessageSecretStore(backend: RecordBackend): SecretStore {
  let tail = Promise.resolve();
  const serialize = (work: () => Promise<unknown>): Promise<unknown> => {
    const next = tail.then(work);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const readIndex = async (shard: string): Promise<string[]> => {
    const value = await backend.read(indexKey(shard));
    if (value == null) return [];
    if (
      !Array.isArray(value) ||
      value.some((field) => typeof field !== 'string' || !messageSecretId(field) || shardOf(field) !== shard)
    ) {
      throw new Error('Invalid message-secret index');
    }
    return [...new Set<string>(value)];
  };
  return createMessageSecretStore({
    async read(field) {
      await tail;
      return backend.read(recordKey(field));
    },
    async write(field, value) {
      await serialize(async () => {
        const shard = shardOf(field);
        const index = await readIndex(shard);
        if (!index.includes(field)) await backend.write(indexKey(shard), [...index, field]);
        await backend.write(recordKey(field), value);
      });
    },
    async remove(field) {
      await serialize(async () => {
        const shard = shardOf(field);
        await backend.remove(recordKey(field));
        const index = await readIndex(shard);
        if (index.includes(field))
          await backend.write(
            indexKey(shard),
            index.filter((item) => item !== field),
          );
      });
    },
    async *fields(prefix) {
      await tail;
      for (const shard of SHARDS) {
        for (const field of await readIndex(shard)) if (field.startsWith(prefix)) yield field;
      }
    },
  });
}
