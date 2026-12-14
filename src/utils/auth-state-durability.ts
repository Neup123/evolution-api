import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

export async function readAuthFile(path: string, decode: (text: string) => any): Promise<any> {
  try {
    return decode(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw new Error('Auth file read or decode failed');
  }
}
export async function atomicAuthWrite(path: string, text: string): Promise<void> {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, text, { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } catch {
    throw new Error('Auth file write failed');
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

export function requireValidCredentials<T>(creds: T): T {
  const value = creds as any;
  if (!value || typeof value !== 'object' || !value.noiseKey || !value.signedIdentityKey || !value.signedPreKey) {
    throw new Error('Stored credentials are corrupt; restore a verified backup');
  }
  return creds;
}

export function decodeStoredCredentials(value: unknown, decode: (text: string) => any): any {
  // Prisma historically wraps the BufferJSON string in JSON a second time.
  if (typeof value !== 'string') throw new Error('Invalid stored credentials');
  try {
    const inner = JSON.parse(value);
    const creds = decode(typeof inner === 'string' ? inner : value);
    return requireValidCredentials(creds);
  } catch {
    throw new Error('Stored credentials are corrupt; restore a verified backup');
  }
}

export async function boundedAuthOperations<T>(operations: Array<() => Promise<T>>, width = 32): Promise<T[]> {
  const out: T[] = [];
  if (!Number.isInteger(width) || width < 1) throw new Error('Invalid auth batch width');
  for (let i = 0; i < operations.length; i += width) {
    // All operations in a started chunk must settle before propagating failure.
    // Avoid a native retry overtaking a still-running write from this attempt.
    const settled = await Promise.allSettled(operations.slice(i, i + width).map((op) => Promise.resolve().then(op)));
    if (settled.some((result) => result.status === 'rejected')) throw new Error('Auth batch operation failed');
    for (const result of settled) if (result.status === 'fulfilled') out.push(result.value);
  }
  return out;
}

export function serializeAuthWrites() {
  let tail = Promise.resolve();
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const next = tail.then(operation);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}
