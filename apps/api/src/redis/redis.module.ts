import { Global, Inject, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';
import { ENV, type Env } from '../config/env';

/**
 * Shared Redis client for the cache and rate limits.
 * Short timeouts on purpose: both callers fail open (fall back to Postgres or let the request through),
 * so a slow or missing Redis must cost milliseconds, not hang the request.
 * While the connection is down, callers check `isAvailable()` and skip Redis entirely (fail fast), so an
 * outage costs nothing per request instead of one command timeout per call.
 * BullMQ opens its own connections (see QueueService), because workers need blocking commands.
 */
@Injectable()
export class RedisService extends Redis implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Redis');
  private lastErrorLog = 0;

  constructor(@Inject(ENV) env: Env) {
    super(env.REDIS_URL, {
      connectionName: 'funnel-lab',
      maxRetriesPerRequest: 1,
      commandTimeout: 300,
      enableAutoPipelining: true,
    });
    this.on('error', (err: Error) => {
      // Reconnect attempts fire this repeatedly; one log line per 10 s is enough.
      if (Date.now() - this.lastErrorLog > 10_000) {
        this.lastErrorLog = Date.now();
        this.logger.warn(`Redis error: ${err.message || (err as NodeJS.ErrnoException).code || err.name}`);
      }
    });
  }

  /** Boot waits briefly for the first connection, so the first requests do not skip a perfectly healthy Redis. */
  async onModuleInit() {
    if (this.isAvailable()) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.off('ready', done);
        resolve();
      };
      const timer = setTimeout(done, 2000);
      this.once('ready', done);
    });
  }

  /** Connected and ready for commands. False while (re)connecting: the caller should not wait for a timeout. */
  isAvailable(): boolean {
    return this.status === 'ready';
  }

  async isHealthy(): Promise<boolean> {
    if (!this.isAvailable()) return false;
    try {
      return (await this.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy() {
    // QUIT would sit in the offline queue while Redis is down: just drop the connection then.
    if (!this.isAvailable()) return this.disconnect();
    await this.quit().catch(() => this.disconnect());
  }
}

@Global()
@Module({ providers: [RedisService], exports: [RedisService] })
export class RedisModule {}
