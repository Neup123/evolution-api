export interface ICache {
  get(key: string): Promise<any>;

  hGet(key: string, field: string): Promise<any>;

  set(key: string, value: any, ttl?: number): void;

  hSet(key: string, field: string, value: any): Promise<void>;

  // Strict hash operations for durable auth records. Legacy cache calls retain
  // their best-effort behavior; auth operations must propagate storage errors.
  hGetStrict?(key: string, field: string): Promise<any>;
  hSetStrict?(key: string, field: string, value: any): Promise<void>;
  hDeleteStrict?(key: string, field: string): Promise<void>;
  deleteStrict?(key: string): Promise<void>;
  hFields?(key: string, prefix: string): AsyncIterable<string>;

  has(key: string): Promise<boolean>;

  keys(appendCriteria?: string): Promise<string[]>;

  delete(key: string | string[]): Promise<number>;

  hDelete(key: string, field: string): Promise<any>;

  deleteAll(appendCriteria?: string): Promise<number>;
}
