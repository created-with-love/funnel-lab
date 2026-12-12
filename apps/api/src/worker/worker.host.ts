import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { ENV, type Env } from '../config/env';
import { JOBS, QUEUES, backoffDelay, type JobName, type QueueName } from '../queue/jobs';
import { QueueService } from '../queue/queue.service';
import { inJobSpan, TRACE_KEY } from '../common/trace';
import { JobHandlers, type JobContext } from './job-handlers';

/** How many jobs of each queue one process runs at the same time. */
// webhooks: each job holds one database connection for its transaction and may need a second one (FakeProvider's
// lookup); 4 × 2 plus the relay and maintenance stays within the pool (DATABASE_POOL_SIZE, 10 by default).
const CONCURRENCY: Record<QueueName, number> = { funnels: 10, email: 5, maintenance: 1, webhooks: 4, 'fake-provider': 5 };
/** How long shutdown waits for running jobs. Closing also waits for Redis, which may never come back. */
const SHUTDOWN_GRACE_MS = 10_000;

/** Consumer side of BullMQ: one Worker per queue, graceful shutdown, failed jobs kept as the dead-letter queue. */
@Injectable()
export class WorkerHost implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Worker');
  private workers: Worker[] = [];

  constructor(
    private readonly jobs: JobHandlers,
    private readonly queues: QueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onApplicationBootstrap() {
    // Workers block on Redis (BRPOPLPUSH-style), so BullMQ requires maxRetriesPerRequest: null here.
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null };
    this.workers = QUEUES.map((queue) => {
      const worker = new Worker(queue, (job) => this.process(job), {
        connection,
        concurrency: CONCURRENCY[queue],
        settings: { backoffStrategy: (attemptsMade: number) => backoffDelay(attemptsMade) },
      });
      worker.on('failed', (job, err) => {
        if (!job) return;
        const dead = job.attemptsMade >= (job.opts.attempts ?? 1) || err instanceof UnrecoverableError;
        const line = `${job.name} ${job.id} failed (attempt ${job.attemptsMade}): ${err.message}`;
        if (dead) this.logger.error(`DEAD ${line}`);
        else this.logger.warn(line);
      });
      // Connection errors repeat on every reconnect attempt while Redis is down: log one line per queue per 10 s.
      let lastLog = 0;
      worker.on('error', (err) => {
        if (Date.now() - lastLog < 10_000) return;
        lastLog = Date.now();
        this.logger.error(`Worker ${queue}: ${err.message || (err as NodeJS.ErrnoException).code || err.name}`);
      });
      return worker;
    });

    await this.registerSchedules();
    // Schedules live in Redis. If Redis loses its data (a restart without persistence, as on the free demo), they
    // would be gone until the next deploy; re-registering is idempotent, so just do it every 10 minutes.
    this.scheduleTimer = setInterval(() => void this.registerSchedules().catch(() => undefined), 600_000);
    this.scheduleTimer.unref();
    this.logger.log(`Consuming ${QUEUES.join(', ')}`);
  }

  private scheduleTimer?: NodeJS.Timeout;

  /** Repeatable jobs: upsert is idempotent, so every worker process can call it, at start and periodically. */
  private async registerSchedules() {
    const maintenance = this.queues.get('maintenance');
    await maintenance.upsertJobScheduler('outbox-cleanup', { every: 3600_000 }, { name: 'outbox.cleanup', data: {} });
    await maintenance.upsertJobScheduler('webhook-sweep', { every: 300_000 }, { name: 'webhook.sweep', data: {} });
    await maintenance.upsertJobScheduler('analytics-rollup', { every: 60_000 }, { name: 'analytics.rollup', data: {} });
  }

  /**
   * Waits for running jobs to finish before the process exits (SIGTERM on deploy), but not forever:
   * with Redis down `close()` hangs until it is back. A job cut off here is not lost: BullMQ sees it as
   * stalled and another worker runs it again (handlers are idempotent).
   */
  async onApplicationShutdown() {
    clearInterval(this.scheduleTimer);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => (timer = setTimeout(resolve, SHUTDOWN_GRACE_MS, 'timeout')));
    const closed = Promise.all(this.workers.map((w) => w.close())).then(() => 'closed' as const);
    if ((await Promise.race([closed, timeout])) === 'timeout') {
      this.logger.warn(`Workers did not close within ${SHUTDOWN_GRACE_MS / 1000} s (Redis down?), exiting anyway`);
    }
    clearTimeout(timer);
  }

  private async process(job: Job) {
    const def = JOBS[job.name as JobName];
    // No retries for a job that can never succeed: it goes straight to the failed (dead-letter) set.
    if (!def) throw new UnrecoverableError(`Unknown job "${job.name}"`);
    const payload = def.payload.safeParse(job.data);
    if (!payload.success) {
      // One short line for the log: "path: message; path: message".
      const issues = payload.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
      throw new UnrecoverableError(`Invalid payload: ${issues}`);
    }
    const handler = this.jobs.handlers[job.name as JobName] as (p: unknown, ctx: JobContext) => Promise<unknown>;
    const attempt = job.attemptsMade + 1;
    const attributes = { 'messaging.system': 'bullmq', 'messaging.destination.name': job.queueName, 'messaging.message.id': job.id ?? '', attempt };
    return inJobSpan(job.name, (job.data as Record<string, unknown>)[TRACE_KEY], attributes, () =>
      handler(payload.data, { attempt, final: attempt >= (job.opts.attempts ?? 1) }),
    );
  }
}
