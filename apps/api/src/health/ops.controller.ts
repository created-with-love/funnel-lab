import { Controller, Get, Inject, NotFoundException, Req, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { Public } from '../common/http';
import { ENV, type Env } from '../config/env';
import { MAX_OUTBOX_ATTEMPTS } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Operational view: queue depth, dead jobs, outbox backlog. The alert rules in docs/architecture.md
 * are written against these numbers. The counts are global (every tenant), so it is for operators only:
 * `Authorization: Bearer $OPS_TOKEN`, and without OPS_TOKEN configured the endpoint does not exist.
 */
@Public()
@Controller('ops')
export class OpsController {
  private readonly token?: Buffer;

  constructor(
    private readonly queues: QueueService,
    private readonly prisma: PrismaService,
    @Inject(ENV) env: Env,
  ) {
    this.token = env.OPS_TOKEN ? digest(env.OPS_TOKEN) : undefined;
  }

  @Get('queues')
  async queuesStatus(@Req() req: Request) {
    this.authorize(req.headers.authorization);
    const waiting = { dispatchedAt: null, attempts: { lt: MAX_OUTBOX_ATTEMPTS } };
    const [queues, pending, dead, oldest] = await Promise.all([
      this.queues.counts().catch(() => null),
      this.prisma.outboxMessage.count({ where: waiting }),
      this.prisma.outboxMessage.count({ where: { dispatchedAt: null, attempts: { gte: MAX_OUTBOX_ATTEMPTS } } }),
      this.prisma.outboxMessage.findFirst({ where: waiting, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    return {
      queues, // null when Redis is unreachable
      outbox: { pending, dead, oldestPendingAgeSeconds: oldest ? Math.round((Date.now() - oldest.createdAt.getTime()) / 1000) : 0 },
    };
  }

  private authorize(header: string | undefined) {
    if (!this.token) throw new NotFoundException();
    const given = header?.startsWith('Bearer ') ? header.slice(7) : '';
    // Hashing first gives equal lengths, so the comparison is constant-time even for a wrong-length token.
    if (!timingSafeEqual(digest(given), this.token)) throw new UnauthorizedException('Ops token required');
  }
}
