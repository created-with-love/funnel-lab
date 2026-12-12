import { Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public, SkipOriginCheck } from '../common/http';
import { OpsTokenGuard } from '../common/ops-token.guard';
import { ZodPipe } from '../common/zod.pipe';
import { MAX_OUTBOX_ATTEMPTS, OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

const WebhookFilter = z.object({ status: z.enum(['received', 'processed', 'ignored', 'dead']).default('dead') });

/**
 * Operational view and controls: queue depth, dead jobs, outbox backlog, webhook inbox. The alert rules in
 * docs/architecture.md are written against these numbers. Global data (every tenant), so operators only.
 */
@Public()
@SkipOriginCheck() // bearer token, no cookies: CSRF does not apply
@UseGuards(OpsTokenGuard)
@Controller('ops')
export class OpsController {
  constructor(
    private readonly queues: QueueService,
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Deploy check for TRUST_PROXY_HOPS: the address rate limits key on. It must be your own public IP, not the
   * address of Vercel or Render's load balancer (too few hops), and a forged X-Forwarded-For must not change it (too many).
   */
  @Get('client-ip')
  clientIp(@Req() req: Request) {
    return { ip: req.ip, forwardedFor: req.headers['x-forwarded-for'] ?? null };
  }

  @Get('queues')
  async queuesStatus() {
    const waiting = { dispatchedAt: null, attempts: { lt: MAX_OUTBOX_ATTEMPTS } };
    const [queues, pending, dead, oldest, inbox] = await Promise.all([
      this.queues.counts().catch(() => null),
      this.prisma.outboxMessage.count({ where: waiting }),
      this.prisma.outboxMessage.count({ where: { dispatchedAt: null, attempts: { gte: MAX_OUTBOX_ATTEMPTS } } }),
      this.prisma.outboxMessage.findFirst({ where: waiting, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
      this.prisma.webhookInbox.groupBy({ by: ['status'], _count: true, where: { status: { in: ['received', 'dead'] } } }),
    ]);
    const inboxCount = (status: string) => inbox.find((r) => r.status === status)?._count ?? 0;
    return {
      queues, // null when Redis is unreachable
      outbox: { pending, dead, oldestPendingAgeSeconds: oldest ? Math.round((Date.now() - oldest.createdAt.getTime()) / 1000) : 0 },
      webhooks: { received: inboxCount('received'), dead: inboxCount('dead') },
    };
  }

  /** Runbook step 1: what is stuck and why (docs/architecture.md → "Runbook: мертвий вебхук"). */
  @Get('webhooks')
  webhooks(@Query(new ZodPipe(WebhookFilter)) { status }: z.infer<typeof WebhookFilter>) {
    return this.prisma.webhookInbox.findMany({
      where: { status },
      orderBy: { receivedAt: 'desc' },
      take: 100,
      select: { id: true, provider: true, eventId: true, type: true, status: true, attempts: true, note: true, receivedAt: true, processedAt: true },
    });
  }

  /**
   * Runbook step 2: after fixing the cause, process the stored webhook again. Safe for any row: processing is
   * idempotent. A processed row ends as "ignored: Stale" and the subscription stays as it is; a "received" row whose
   * job was lost gets a new one (the worker locks the row, so a second job for it is harmless).
   */
  @Post('webhooks/:id/replay')
  @HttpCode(202)
  async replay(@Param('id', ParseUUIDPipe) id: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.webhookInbox.updateMany({
        where: { id },
        data: { status: 'received', attempts: 0, note: 'Replayed by an operator', processedAt: null },
      });
      if (count === 0) throw new NotFoundException('Webhook not found');
      await this.outbox.add(tx, 'webhook.process', { inboxId: id });
    });
    return { replayed: true };
  }
}
