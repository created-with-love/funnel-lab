import { Injectable, Logger } from '@nestjs/common';
import type { z } from 'zod';
import { RedisService } from '../redis/redis.module';

export interface CacheResult<T> {
  value: T;
  /** HIT: from Redis. MISS: loaded from the source and stored. BYPASS: Redis was unavailable. */
  status: 'HIT' | 'MISS' | 'BYPASS';
}

/**
 * Cache-aside on top of Redis (ADR-002, docs/architecture.md → "Кеш").
 * - Fail open: if Redis errors, the loader runs and the request still succeeds.
 *   While Redis is known to be down, it is not even asked (fail fast, no timeout per request).
 * - Single flight: concurrent misses for the same key in this process share one load (no stampede).
 * - TTL jitter: keys written together do not all expire in the same second.
 * - `null` is cached too (negative caching), so scanning random slugs does not hammer Postgres.
 * - Cached values are checked against a schema: an entry that does not parse (corrupted, or written
 *   by another version of the code) is deleted and reloaded instead of breaking every request until it expires.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger('Cache');
  private readonly inFlight = new Map<string, Promise<CacheResult<unknown>>>();

  constructor(private readonly redis: RedisService) {}

  getOrLoad<T>(
    key: string,
    ttl: number | ((value: T) => number),
    load: () => Promise<T>,
    schema?: z.ZodType<T>,
  ): Promise<CacheResult<T>> {
    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<CacheResult<T>>;

    const run = this.read<T>(key, ttl, load, schema).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, run);
    return run;
  }

  /** Best effort. Callers that must not miss an invalidation also schedule it through the outbox. */
  async invalidate(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    if (!this.redis.isAvailable()) {
      this.logger.warn(`Invalidation skipped for ${keys.join(', ')}: Redis is ${this.redis.status}`);
      return;
    }
    try {
      await this.redis.del(...keys);
    } catch (err) {
      this.logger.warn(`Invalidation failed for ${keys.join(', ')}: ${(err as Error).message}`);
    }
  }

  private async read<T>(
    key: string,
    ttl: number | ((value: T) => number),
    load: () => Promise<T>,
    schema?: z.ZodType<T>,
  ): Promise<CacheResult<T>> {
    if (!this.redis.isAvailable()) return { value: await load(), status: 'BYPASS' };

    let cached: string | null;
    try {
      cached = await this.redis.get(key);
    } catch (err) {
      this.logger.warn(`Cache read failed for ${key}, falling back to source: ${(err as Error).message}`);
      return { value: await load(), status: 'BYPASS' };
    }
    if (cached !== null) {
      const hit = this.decode(cached, schema);
      if (hit.ok) return { value: hit.value, status: 'HIT' };
      this.logger.warn(`Dropping unreadable cache entry ${key}`);
      await this.redis.del(key).catch(() => undefined);
    }

    const value = await load();
    try {
      const seconds = typeof ttl === 'function' ? ttl(value) : ttl;
      await this.redis.set(key, JSON.stringify(value ?? null), 'EX', withJitter(seconds));
    } catch (err) {
      this.logger.warn(`Cache write failed for ${key}: ${(err as Error).message}`);
    }
    return { value, status: 'MISS' };
  }

  private decode<T>(raw: string, schema?: z.ZodType<T>): { ok: true; value: T } | { ok: false } {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
    if (!schema) return { ok: true, value: json as T };
    const parsed = schema.safeParse(json);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
  }
}

/** ±10 % so keys written in the same burst expire at different moments. */
export function withJitter(ttlSeconds: number, random = Math.random): number {
  return Math.max(1, Math.round(ttlSeconds * (0.9 + random() * 0.2)));
}
