import { ICache } from '@api/abstract/abstract.cache';
import { Logger } from '@config/logger.config';
import { BufferJSON } from 'baileys';

export class CacheService {
  private readonly logger = new Logger('CacheService');

  constructor(private readonly cache: ICache) {
    if (cache) {
      this.logger.verbose(`cacheservice created using cache engine: ${cache.constructor?.name}`);
    } else {
      this.logger.verbose(`cacheservice disabled`);
    }
  }

  async get(key: string): Promise<any> {
    if (!this.cache) {
      return;
    }
    return this.cache.get(key);
  }

  // Preserve the existing two-layer hash serialization so these records remain
  // compatible with old cache readers. Unlike best-effort cache calls, failures
  // must reach Baileys to allow its retry/retention machinery to run.
  async hGetStrict(key: string, field: string) {
    if (!this.cache?.hGetStrict) throw new Error('Strict hash read unavailable');
    const data = await this.cache.hGetStrict(key, field);
    return data === null || data === undefined ? null : JSON.parse(data, BufferJSON.reviver);
  }

  async hSetStrict(key: string, field: string, value: any): Promise<void> {
    if (!this.cache?.hSetStrict) throw new Error('Strict hash write unavailable');
    await this.cache.hSetStrict(key, field, JSON.stringify(value, BufferJSON.replacer));
  }

  async deleteStrict(key: string): Promise<void> {
    if (!this.cache?.deleteStrict) throw new Error('Strict cache delete unavailable');
    await this.cache.deleteStrict(key);
  }

  async hDeleteStrict(key: string, field: string): Promise<void> {
    if (!this.cache?.hDeleteStrict) throw new Error('Strict hash delete unavailable');
    await this.cache.hDeleteStrict(key, field);
  }

  hFields(key: string, prefix: string): AsyncIterable<string> {
    if (!this.cache?.hFields) throw new Error('Hash enumeration unavailable');
    return this.cache.hFields(key, prefix);
  }

  public async hGet(key: string, field: string) {
    if (!this.cache) {
      return null;
    }
    try {
      const data = await this.cache.hGet(key, field);

      if (data) {
        return JSON.parse(data, BufferJSON.reviver);
      }

      return null;
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  async set(key: string, value: any, ttl?: number) {
    if (!this.cache) {
      return;
    }
    this.cache.set(key, value, ttl);
  }

  public async hSet(key: string, field: string, value: any) {
    if (!this.cache) {
      return;
    }
    try {
      const json = JSON.stringify(value, BufferJSON.replacer);

      await this.cache.hSet(key, field, json);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async has(key: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.has(key);
  }

  async delete(key: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.delete(key);
  }

  async hDelete(key: string, field: string) {
    if (!this.cache) {
      return false;
    }
    try {
      await this.cache.hDelete(key, field);
      return true;
    } catch (error) {
      this.logger.error(error);
      return false;
    }
  }

  async deleteAll(appendCriteria?: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.deleteAll(appendCriteria);
  }

  async keys(appendCriteria?: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.keys(appendCriteria);
  }
}
