import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import { currentTraceparent, TRACE_KEY } from '../common/trace';
import { ENV, type Env } from '../config/env';
import { attemptsFor, JOBS, MAX_ATTEMPTS, QUEUES, type JobName, type JobPayload, type QueueName } from './jobs';

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: MAX_ATTEMPTS,
  backoff: { type: 'jitter' }, // implemented by backoffDelay() in the worker settings
  // Completed jobs are kept for a day: long enough to deduplicate a re-sent outbox row by job id.
  removeOnComplete: { age: 24 * 3600, count: 5000 },
  // Failed jobs are the dead-letter queue: kept a week for inspection and manual retry.
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** Producer side of BullMQ: one Queue per name, typed `add()`. */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger('Queue');
  private readonly queues: Record<QueueName, Queue>;
  /** Filled once each queue has connected; the ioredis status then follows reconnects. */
  private readonly clients = new Map<QueueName, { status: string }>();

  constructor(@Inject(ENV) env: Env) {
    // Producers fail fast when Redis is down (no offline queue), so the caller can react instead of hanging.
    // commandTimeout: a slow-but-connected Redis must not hold the outbox relay's DB transaction for long.
    const connection = { url: env.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 2000 };
    let lastLog = 0;
    this.queues = Object.fromEntries(
      QUEUES.map((name) => {
        const queue = new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
        // Without a listener BullMQ prints a full stack trace on every reconnect attempt while Redis is down.
        queue.on('error', (err) => {
          if (Date.now() - lastLog < 10_000) return;
          lastLog = Date.now();
          this.logger.error(`Queue ${name}: ${err.message || (err as NodeJS.ErrnoException).code || err.name}`);
        });
        queue.backend.client.then((client) => this.clients.set(name, client), () => undefined);
        return [name, queue];
      }),
    ) as Record<QueueName, Queue>;
  }

  async add<N extends JobName>(name: N, payload: JobPayload<N>, opts: JobsOptions = {}) {
    const def = JOBS[name];
    const data = { ...def.payload.parse(payload), [TRACE_KEY]: currentTraceparent() };
    return this.queues[def.queue].add(name, data, { attempts: attemptsFor(name), ...opts });
  }

  /**
   * Adds a job built from an outbox row. The row id is the job id, so adding it twice is a no-op.
   * The trace context is the one of the request that wrote the row, not the relay's.
   */
  async addRaw(queue: string, name: string, payload: unknown, jobId: string, traceparent?: string | null) {
    const q = this.queues[queue as QueueName];
    if (!q) throw new Error(`Unknown queue "${queue}"`);
    return q.add(name, { ...(payload as object), [TRACE_KEY]: traceparent ?? undefined }, { jobId, attempts: attemptsFor(name) });
  }

  /**
   * Whether the producer connection of this queue is up. Lets the outbox relay tell "Redis is down"
   * (wait, nothing is wrong with the row) from "this row cannot be added" (skip it, count the attempt).
   */
  isConnected(queue: string): boolean {
    return this.clients.get(queue as QueueName)?.status === 'ready';
  }

  get(name: QueueName): Queue {
    return this.queues[name];
  }

  async counts() {
    const entries = await Promise.all(
      QUEUES.map(async (name) => [name, await this.queues[name].getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed')] as const),
    );
    return Object.fromEntries(entries);
  }

  async onModuleDestroy() {
    // With Redis down, close() rejects ("Stream isn't writeable"): nothing to clean up then, so do not fail shutdown.
    await Promise.allSettled(Object.values(this.queues).map((q) => q.close()));
  }
}
