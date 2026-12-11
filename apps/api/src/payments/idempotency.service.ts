import { ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** A first request that has not finished after this long crashed: a retry may take its key over. */
const ABANDONED_MS = 60_000;

/**
 * Idempotency-Key, the way payment APIs do it (Stripe's semantics):
 * - first request with a key claims it (row with no response yet), runs, stores the response for 24 hours;
 * - the same key again → the stored response, without running anything (a double click or a network retry);
 * - the same key while the first is still running → 409, try again in a moment;
 * - the same key with a different body → 422: that is a client bug, not a retry.
 * If the work throws, the claim is released, so the client can retry with the same key.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  async run<T extends Prisma.InputJsonValue>(scope: string, key: string, request: unknown, work: () => Promise<T>): Promise<T> {
    const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    // The claim's createdAt identifies it: if this request is ever taken over (it looked abandoned), its late finish
    // must not overwrite or release the new owner's claim.
    let claimedAt = new Date();
    const claimed = await this.prisma.idempotencyKey.createMany({ data: [{ scope, key, requestHash, createdAt: claimedAt }], skipDuplicates: true });

    if (claimed.count === 0) {
      const existing = await this.prisma.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
      if (!existing) return this.run(scope, key, request, work); // expired between the two queries
      if (existing.requestHash !== requestHash) {
        throw new UnprocessableEntityException('This Idempotency-Key was already used with a different request');
      }
      if (existing.response !== null) return existing.response as T;
      const abandoned = Date.now() - existing.createdAt.getTime() > ABANDONED_MS;
      claimedAt = new Date();
      const takenOver =
        abandoned &&
        (await this.prisma.idempotencyKey.updateMany({ where: { scope, key, response: { equals: Prisma.DbNull }, createdAt: existing.createdAt }, data: { createdAt: claimedAt } })).count === 1;
      if (!takenOver) throw new ConflictException('A request with this Idempotency-Key is still in progress');
    }

    try {
      const response = await work();
      await this.prisma.idempotencyKey.updateMany({ where: { scope, key, createdAt: claimedAt }, data: { response } });
      return response;
    } catch (err) {
      await this.prisma.idempotencyKey.deleteMany({ where: { scope, key, createdAt: claimedAt, response: { equals: Prisma.DbNull } } });
      throw err;
    }
  }
}
