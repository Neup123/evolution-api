import { ICache } from '@api/abstract/abstract.cache';
import { CacheConf, CacheConfRedis, ConfigService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BufferJSON } from 'baileys';
import { RedisClientType } from 'redis';

import { redisClient } from './rediscache.client';

export class RedisCache implements ICache {
  private readonly logger = new Logger('RedisCache');
  private client: RedisClientType;
  private conf: CacheConfRedis;

  constructor(
    private readonly configService: ConfigService,
    private readonly module: string,
  ) {
    this.conf = this.configService.get<CacheConf>('CACHE')?.REDIS;
    this.client = redisClient.getConnection();
  }
  async get(key: string): Promise<any> {
    try {
      return JSON.parse(await this.client.get(this.buildKey(key)));
    } catch (error) {
      this.logger.error(error);
    }
  }

  async hGetStrict(key: string, field: string) {
    const data = await this.client.hGet(this.buildKey(key), field);
    return data === undefined || data === null ? null : JSON.parse(data, BufferJSON.reviver);
  }

  async hSetStrict(key: string, field: string, value: any): Promise<void> {
    await this.client.hSet(this.buildKey(key), field, JSON.stringify(value, BufferJSON.replacer));
  }

  async deleteStrict(key: string): Promise<void> {
    await this.client.del(this.buildKey(key));
  }

  async hDeleteStrict(key: string, field: string): Promise<void> {
    await this.client.hDel(this.buildKey(key), field);
  }

  async *hFields(key: string, prefix: string): AsyncIterable<string> {
    if (!/^[a-z-]+$/.test(prefix)) throw new Error('Invalid hash field prefix');
    let cursor = 0;
    do {
      const result = await this.client.hScan(this.buildKey(key), cursor, { MATCH: prefix + '*', COUNT: 100 });
      cursor = result.cursor;
      for (const { field } of result.tuples) {
        const name = String(field);
        if (name.startsWith(prefix)) yield name;
      }
    } while (cursor !== 0);
  }

  async hGet(key: string, field: string) {
    try {
      return await this.hGetStrict(key, field);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async set(key: string, value: any, ttl?: number) {
    try {
      await this.client.setEx(this.buildKey(key), ttl || this.conf?.TTL, JSON.stringify(value));
    } catch (error) {
      this.logger.error(error);
    }
  }

  async hSet(key: string, field: string, value: any) {
    try {
      await this.hSetStrict(key, field, value);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async has(key: string) {
    try {
      return (await this.client.exists(this.buildKey(key))) > 0;
    } catch (error) {
      this.logger.error(error);
    }
  }

  async delete(key: string) {
    try {
      return await this.client.del(this.buildKey(key));
    } catch (error) {
      this.logger.error(error);
    }
  }

  async hDelete(key: string, field: string) {
    try {
      return await this.client.hDel(this.buildKey(key), field);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async deleteAll(appendCriteria?: string) {
    try {
      const keys = await this.keys(appendCriteria);
      if (!keys?.length) {
        return 0;
      }

      return await this.client.del(keys);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async keys(appendCriteria?: string) {
    try {
      const match = `${this.buildKey('')}${appendCriteria ? `${appendCriteria}:` : ''}*`;
      const keys = [];
      for await (const key of this.client.scanIterator({
        MATCH: match,
        COUNT: 100,
      })) {
        keys.push(key);
      }

      return [...new Set(keys)];
    } catch (error) {
      this.logger.error(error);
    }
  }

  buildKey(key: string) {
    return `${this.conf?.PREFIX_KEY}:${this.module}:${key}`;
  }
}
