import { Injectable } from '@nestjs/common';
import { JOBS, type JobName, type JobPayload } from '../queue/jobs';
import type { Prisma } from '../generated/prisma/client';
import { currentTraceparent } from '../common/trace';

/** A row that failed this many times (with Redis up) is dead: it stays in the table for a human, the relay ignores it. */
export const MAX_OUTBOX_ATTEMPTS = 10;

/**
 * Writes a job into the outbox table. Always call it with the transaction client of the business write:
 * the job then exists if and only if the data change committed (ADR-002).
 */
@Injectable()
export class OutboxService {
  async add<N extends JobName>(tx: Prisma.TransactionClient, name: N, payload: JobPayload<N>) {
    const def = JOBS[name];
    const data = { queue: def.queue, name, payload: def.payload.parse(payload) as Prisma.InputJsonValue, traceparent: currentTraceparent() ?? null };
    await tx.outboxMessage.create({ data });
  }
}
