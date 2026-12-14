import { Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import { RedisService } from '../redis/redis.module';

/**
 * Fixed-window counter in Redis, atomic thanks to Lua: INCR + PEXPIRE + block in one round trip.
 * Lives in Redis rather than process memory so that limits hold across every API instance
 * (with in-memory counters, N instances would allow N × limit).
 *
 * KEYS[1] hit counter, KEYS[2] block marker; ARGV ttl ms, limit, block ms (0 = until the window resets).
 * Returns { hits, ms until window resets, blocked 0/1, ms until block ends }.
 */
const SCRIPT = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl > 0 then
  return { tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1]), 1, blockTtl }
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if hits > tonumber(ARGV[2]) then
  local block = tonumber(ARGV[3])
  if block <= 0 then block = math.max(ttl, 1) end
  redis.call('SET', KEYS[2], '1', 'PX', block)
  return { hits, ttl, 1, block }
end
return { hits, ttl, 0, 0 }
`;

export interface RateLimitResult {
  hits: number;
  blocked: boolean;
  /** Milliseconds until the caller may try again (0 when not blocked). */
  retryAfterMs: number;
  resetMs: number;
}

const ALLOWED: RateLimitResult = { hits: 0, blocked: false, retryAfterMs: 0, resetMs: 0 };

@Injectable()
export class RateLimiter implements ThrottlerStorage {
  private readonly logger = new Logger('RateLimiter');
  private lastWarn = 0;

  constructor(private readonly redis: RedisService) {}

  /**
   * Fails open: if Redis is down the request is allowed and a warning is logged.
   * For this product, availability of sign-in and funnels beats strict limits during a Redis outage;
   * a payment endpoint would make the opposite choice.
   *
   * `blockMs` 0 blocks only until the current window resets (no extra penalty period).
   */
  async consume(key: string, limit: number, windowMs: number, blockMs = windowMs): Promise<RateLimitResult> {
    // Known outage: skip the call instead of waiting for a command timeout on every request.
    if (!this.redis.isAvailable()) {
      this.warn(`Rate limits skipped: Redis is ${this.redis.status}`);
      return ALLOWED;
    }
    try {
      const [hits, resetMs, blocked, blockLeft] = (await this.redis.eval(
        SCRIPT, 2, `rl:${key}`, `rl:${key}:blocked`, windowMs, limit, blockMs,
      )) as [number, number, number, number];
      return { hits, blocked: blocked === 1, retryAfterMs: blocked === 1 ? blockLeft : 0, resetMs: Math.max(0, resetMs) };
    } catch (err) {
      this.warn(`Rate limit check skipped (${key}): ${(err as Error).message}`);
      return ALLOWED;
    }
  }

  /** Forgets a key, e.g. failed sign-ins after a successful one. Best effort, like the rest of the limiter. */
  async reset(key: string): Promise<void> {
    if (!this.redis.isAvailable()) return;
    await this.redis.del(`rl:${key}`, `rl:${key}:blocked`).catch((err: Error) => this.warn(`Rate limit reset skipped (${key}): ${err.message}`));
  }

  /** @nestjs/throttler storage contract (times in seconds), so the global guard shares the same Redis counters. */
  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    const r = await this.consume(`${throttlerName}:${key}`, limit, ttl, blockDuration);
    return {
      totalHits: r.hits,
      timeToExpire: Math.ceil(r.resetMs / 1000),
      isBlocked: r.blocked,
      timeToBlockExpire: Math.ceil(r.retryAfterMs / 1000),
    };
  }

  /** Every request would log the same line during an outage: one per 10 s is enough. */
  private warn(message: string) {
    if (Date.now() - this.lastWarn < 10_000) return;
    this.lastWarn = Date.now();
    this.logger.warn(message);
  }
}
