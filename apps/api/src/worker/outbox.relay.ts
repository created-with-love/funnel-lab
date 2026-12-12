import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { SANDBOX_EMAIL_DOMAIN } from '../demo/demo-content';
import { MAX_OUTBOX_ATTEMPTS } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/jobs';
import { QueueService } from '../queue/queue.service';

const BATCH = 100;
const KEEP_DISPATCHED_DAYS = 7;

/**
 * Moves outbox rows into BullMQ (ADR-002).
 *
 * - `FOR UPDATE SKIP LOCKED`: several worker processes can run the relay; each row goes to one of them.
 * - At least once: if the process dies after `queue.add` but before the row is marked, the next run adds it
 *   again — with the same job id, which BullMQ ignores. Handlers are idempotent anyway.
 * - If Redis is down, the batch stops at the first failure and the rows wait in Postgres. Nothing is lost,
 *   and the outage does not count as an attempt.
 * - If Redis is up but one row cannot be added (e.g. a queue name this version does not know), that row is
 *   skipped so it never blocks the rows behind it, and after MAX_OUTBOX_ATTEMPTS it is parked as dead.
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('OutboxRelay');
  private stopped = false;
  private lastOutageLog = 0;
  private loop?: Promise<void>;
  private wake?: () => void;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onApplicationBootstrap() {
    if (this.env.OUTBOX_POLL_MS > 0) this.loop = this.run();
  }

  async onApplicationShutdown() {
    this.stopped = true;
    this.wake?.();
    await this.loop;
  }

  private async run() {
    while (!this.stopped) {
      let moved = 0;
      try {
        moved = await this.dispatchBatch();
      } catch (err) {
        this.logger.error(`Relay batch failed: ${(err as Error).message}`);
      }
      // A full batch means there is probably more waiting: go again without sleeping.
      if (moved < BATCH && !this.stopped) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.env.OUTBOX_POLL_MS);
          this.wake = () => (clearTimeout(timer), resolve());
        });
      }
    }
  }

  /** Returns how many rows were dispatched. Public so tests can drive it step by step. */
  async dispatchBatch(limit = BATCH): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ id: string; queue: string; name: string; payload: unknown; traceparent: string | null }[]>`
          SELECT id, queue, name, payload, traceparent FROM "OutboxMessage"
          WHERE "dispatchedAt" IS NULL AND attempts < ${MAX_OUTBOX_ATTEMPTS}
          ORDER BY "createdAt"
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED`;

        const sent: string[] = [];
        for (const row of rows) {
          const knownQueue = (QUEUES as readonly string[]).includes(row.queue);
          try {
            // Checked up front: before the first connection, `add` waits for Redis instead of failing.
            if (knownQueue && !this.queues.isConnected(row.queue)) throw new Error('Redis is not connected');
            await this.queues.addRaw(row.queue, row.name, row.payload, row.id, row.traceparent);
            sent.push(row.id);
          } catch (err) {
            const message = (err as Error).message.slice(0, 500);
            if (knownQueue && !this.queues.isConnected(row.queue)) {
              // Redis is down, the row is fine: stop and retry the whole tail on the next tick.
              await tx.outboxMessage.update({ where: { id: row.id }, data: { lastError: message } });
              this.logOutage(message);
              break;
            }
            // Redis answers, so the problem is this row: count the attempt and go on with the rest of the batch.
            const { attempts } = await tx.outboxMessage.update({
              where: { id: row.id },
              data: { attempts: { increment: 1 }, lastError: message },
              select: { attempts: true },
            });
            if (attempts >= MAX_OUTBOX_ATTEMPTS) this.logger.error(`DEAD outbox row ${row.name} ${row.id} after ${attempts} attempts: ${message}`);
            else this.logger.warn(`Could not dispatch ${row.name} ${row.id} (attempt ${attempts}/${MAX_OUTBOX_ATTEMPTS}): ${message}`);
          }
        }
        if (sent.length > 0) {
          await tx.outboxMessage.updateMany({ where: { id: { in: sent } }, data: { dispatchedAt: new Date(), lastError: null } });
        }
        return sent.length;
      },
      { timeout: 15_000 },
    );
  }

  /** The relay polls every 500 ms; during an outage one line per 10 s is enough. */
  private logOutage(message: string) {
    if (Date.now() - this.lastOutageLog < 10_000) return;
    this.lastOutageLog = Date.now();
    this.logger.warn(`Outbox paused, Redis is unavailable: ${message}`);
  }

  /** Hourly housekeeping: old outbox rows, expired sessions and sign-in tokens would otherwise grow forever. */
  /**
   * Expired demo sandboxes. Funnels, versions, tests and memberships go with the workspace (cascade); events, daily
   * stats and checkouts (with their subscriptions) only carry a funnel id, so they are deleted by hand.
   */
  private async deleteExpiredSandboxes(now: Date) {
    const funnels = await this.prisma.funnel.findMany({ where: { workspace: { expiresAt: { lt: now } } }, select: { id: true } });
    const funnelId = { in: funnels.map((f) => f.id) };
    const [, , , , workspaces] = await this.prisma.$transaction([
      this.prisma.event.deleteMany({ where: { funnelId } }),
      this.prisma.dailyFunnelStat.deleteMany({ where: { funnelId } }),
      this.prisma.subscription.deleteMany({ where: { checkout: { funnelId } } }),
      this.prisma.checkout.deleteMany({ where: { funnelId } }),
      this.prisma.workspace.deleteMany({ where: { expiresAt: { lt: now } } }),
    ]);
    return workspaces;
  }

  async cleanup(): Promise<number> {
    const now = Date.now();
    const results = await Promise.all([
      this.prisma.outboxMessage.deleteMany({ where: { dispatchedAt: { lt: new Date(now - KEEP_DISPATCHED_DAYS * 24 * 3600 * 1000) } } }),
      this.prisma.session.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }),
      this.prisma.magicLinkToken.deleteMany({ where: { expiresAt: { lt: new Date(now - 24 * 3600 * 1000) } } }),
      // Idempotency keys promise the same answer for 24 hours; after that a retry is a new request.
      this.prisma.idempotencyKey.deleteMany({ where: { createdAt: { lt: new Date(now - 24 * 3600 * 1000) } } }),
      // Handled webhooks hold customer emails; 30 days is enough to investigate. Dead ones stay until a human acts.
      this.prisma.webhookInbox.deleteMany({ where: { status: { in: ['processed', 'ignored'] }, processedAt: { lt: new Date(now - 30 * 24 * 3600 * 1000) } } }),
    ]);
    results.push(await this.deleteExpiredSandboxes(new Date(now)));
    // Their throwaway users, once no workspace is left (sessions cascade).
    const users = await this.prisma.user.deleteMany({ where: { email: { endsWith: SANDBOX_EMAIL_DOMAIN }, memberships: { none: {} } } });
    results.push(users);
    return results.reduce((sum, r) => sum + r.count, 0);
  }
}
