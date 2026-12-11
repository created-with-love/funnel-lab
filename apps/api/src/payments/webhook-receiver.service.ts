import { BadRequestException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { Prisma } from '../generated/prisma/client';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { PAYMENT_PROVIDER, WebhookMalformed, WebhookRejected, type PaymentProvider } from './provider';

/**
 * HTTP side of the inbox (ADR-003). Does as little as possible so the provider gets its 200 fast:
 * verify the signature, store the event once, queue its processing — all three or nothing.
 */
@Injectable()
export class WebhookReceiver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async receive(providerName: string, rawBody: Buffer | undefined, headers: IncomingHttpHeaders) {
    if (providerName !== this.provider.name) throw new NotFoundException();
    let hook;
    try {
      hook = this.provider.verifyWebhook(rawBody ?? Buffer.alloc(0), headers);
    } catch (err) {
      if (err instanceof WebhookRejected) throw new UnauthorizedException(err.message);
      if (err instanceof WebhookMalformed) throw new BadRequestException(err.message);
      throw err;
    }
    const id = randomUUID();
    const stored = await this.prisma.$transaction(async (tx) => {
      // The unique (provider, eventId) makes a re-delivered event a no-op, even when two copies arrive at once.
      const { count } = await tx.webhookInbox.createMany({
        data: [{ id, provider: this.provider.name, eventId: hook.eventId, type: hook.type, payload: hook.payload as Prisma.InputJsonValue }],
        skipDuplicates: true,
      });
      if (count === 1) await this.outbox.add(tx, 'webhook.process', { inboxId: id });
      return count === 1;
    });
    return { received: true, duplicate: !stored };
  }
}
