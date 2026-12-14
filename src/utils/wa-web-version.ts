import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type WaVersion = [number, number, number];
type FetchResult = { version: unknown; isLatest: boolean; error?: unknown };
type FetchVersion = (options: { signal: AbortSignal }) => Promise<FetchResult>;
type CacheEntry = { version: WaVersion; fetchedAt: number };
export type ResolveOptions = {
  cachePath: string;
  fetchVersion: FetchVersion;
  skipFetch?: boolean;
  force?: boolean;
  maxAgeMs?: number;
  timeoutMs?: number;
  retries?: number;
};
export type ResolveResult = {
  version: WaVersion;
  isLatest: boolean;
  source: 'fetch' | 'cache' | 'fallback';
  error?: 'fetch-failed' | 'unsupported-version' | 'older-version';
  cacheWriteFailed: boolean;
};

// Retain the rc14 patch's known fallback. New protocol families require an
// explicit review of the pinned Baileys/protococktail compatibility.
export const WA_WEB_VERSION_FALLBACK: WaVersion = [2, 3000, 1046341789];

// ClientPayload.UserAgent.AppVersion.tertiary is uint32 in the pinned WAProto.
const MAX_WA_WEB_REVISION = 0xffffffff;

function normalize(value: unknown): WaVersion | undefined {
  const values = typeof value === 'string' ? value.split(/[.,]/).map(Number) : value;
  if (
    !Array.isArray(values) ||
    values.length !== 3 ||
    values[0] !== 2 ||
    values[1] !== 3000 ||
    !Number.isSafeInteger(values[2]) ||
    values[2] <= 0 ||
    values[2] > MAX_WA_WEB_REVISION
  )
    return undefined;
  return [2, 3000, values[2]];
}

async function readCache(path: string): Promise<CacheEntry | undefined> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    const version = normalize(data?.version);
    if (!version) return undefined;
    const fetchedAt =
      Number.isSafeInteger(data.fetchedAt) && data.fetchedAt >= 0 && data.fetchedAt <= Date.now() ? data.fetchedAt : 0;
    return { version, fetchedAt };
  } catch {
    return undefined;
  }
}

async function writeCache(path: string, entry: CacheEntry): Promise<boolean> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(entry, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
    return true;
  } catch {
    return false;
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function boundedFetch(fetchVersion: FetchVersion, timeoutMs: number): Promise<FetchResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fetchVersion({ signal: controller.signal })),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('WA version fetch timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** One resolver per Evolution process; serializes callers and atomic file writes. */
export function createWaVersionResolver() {
  let known: CacheEntry = { version: [...WA_WEB_VERSION_FALLBACK], fetchedAt: 0 };
  let tail = Promise.resolve();
  const resolve = async (options: ResolveOptions): Promise<ResolveResult> => {
    const persisted = await readCache(options.cachePath);
    if (
      persisted &&
      (persisted.version[2] > known.version[2] ||
        (persisted.version[2] === known.version[2] && persisted.fetchedAt > known.fetchedAt))
    ) {
      known = persisted;
    }
    const age = Math.max(0, options.maxAgeMs ?? 6 * 60 * 60 * 1000);
    const fresh = known.fetchedAt > 0 && Date.now() - known.fetchedAt < age;
    let source: ResolveResult['source'] =
      known.fetchedAt || known.version[2] > WA_WEB_VERSION_FALLBACK[2] || persisted?.version[2] === known.version[2]
        ? 'cache'
        : 'fallback';
    let error: ResolveResult['error'];
    if (!options.skipFetch && (options.force || !fresh)) {
      const retries = Math.max(0, Math.min(5, Math.floor(options.retries ?? 2)));
      const timeout = Math.max(1, Math.min(60_000, options.timeoutMs ?? 6000));
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const result = await boundedFetch(options.fetchVersion, timeout);
          const version = normalize(result.version);
          if (!result.isLatest || result.error) {
            error = 'fetch-failed';
          } else if (!version) {
            error = 'unsupported-version';
            break;
          } else if (version[2] < known.version[2]) {
            error = 'older-version';
            break;
          } else {
            known = { version, fetchedAt: Date.now() };
            source = 'fetch';
            error = undefined;
            break;
          }
        } catch {
          error = 'fetch-failed';
        }
      }
    }
    let cacheWriteFailed = false;
    if (
      !persisted ||
      known.version[2] > persisted.version[2] ||
      (known.version[2] === persisted.version[2] && known.fetchedAt > persisted.fetchedAt)
    ) {
      cacheWriteFailed = !(await writeCache(options.cachePath, known));
    }
    return { version: [...known.version], isLatest: source === 'fetch', source, error, cacheWriteFailed };
  };
  return (options: ResolveOptions): Promise<ResolveResult> => {
    const next = tail.then(() => resolve(options));
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

export const resolveWaWebVersion = createWaVersionResolver();

/** Shared configuration for the socket and the public version report. Legacy mode remains the default. */
export function configuredWaVersionOptions(
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
): Pick<ResolveOptions, 'cachePath' | 'skipFetch'> | undefined {
  if (env.EVOLUTION_WA_VERSION_MONOTONIC !== 'true') return undefined;
  return {
    cachePath: env.EVOLUTION_WA_VERSION_CACHE_PATH || join(cwd, 'instances', 'wa-web-version.json'),
    skipFetch: env.EVOLUTION_WA_VERSION_OFFLINE === 'true',
  };
}
