import { Inject, Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import type { Prisma } from '../generated/prisma/client';
import { QueueService } from '../queue/queue.service';
import { PrismaService } from '../prisma/prisma.service';
import type { JobContext } from '../worker/job-handlers';
import { PAYMENT_PROVIDER, type PaymentProvider, type ProviderEvent, type SubscriptionSnapshot } from './provider';
import { canTransition } from './subscription-state';

type Outcome = { status: 'processed' | 'ignored'; note: string };
type InboxRow = { id: string; provider: string; status: string; payload: unknown };

/**
 * Worker side of the inbox (ADR-003): turns a stored webhook into subscription state.
 *
 * Safe against everything providers do: duplicates (the inbox row is locked and only processed once), events out of
 * order (a state older than ours is ignored), nonsense transitions (we ask the provider for the truth instead), and
 * crashes (the job is retried; after the last attempt the row is marked dead for a human).
 */
@Injectable()
export class WebhookProcessor {
  private readonly logger = new Logger('Webhooks');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly queues: QueueService,
  ) {}

  /**
   * Safety net for a lost job: a stored webhook that was never attempted 10 minutes after it arrived (the outbox relay
   * dispatches within a second) lost its BullMQ job, e.g. to a Redis restart without persistence. Queue it again;
   * a duplicate job is harmless because processing locks the row and checks its status.
   */
  async sweep(): Promise<number> {
    const stuck = await this.prisma.webhookInbox.findMany({
      where: { status: 'received', attempts: 0, receivedAt: { lt: new Date(Date.now() - 10 * 60_000) } },
      select: { id: true },
      take: 500,
    });
    for (const { id } of stuck) await this.queues.add('webhook.process', { inboxId: id });
    if (stuck.length > 0) this.logger.warn(`Re-queued ${stuck.length} webhook(s) that had no job`);
    return stuck.length;
  }

  async process(inboxId: string, ctx: JobContext): Promise<Outcome | null> {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const [row] = await tx.$queryRaw<InboxRow[]>`
            SELECT id, provider, status, payload FROM "WebhookInbox" WHERE id = ${inboxId}::uuid FOR UPDATE`;
          if (!row || row.status !== 'received') return null; // duplicate job: already handled
          if (row.provider !== this.provider.name) throw new UnrecoverableError(`No adapter for provider "${row.provider}"`);

          let event: ProviderEvent;
          try {
            event = this.provider.parseEvent(row.payload);
          } catch (err) {
            // Signed by the provider but not understood: retrying cannot help, a developer has to look.
            throw new UnrecoverableError(`Cannot parse payload: ${(err as Error).message.slice(0, 300)}`);
          }
          const outcome = event.subscription
            ? await this.apply(tx, event.subscription)
            : ({ status: 'ignored', note: `No handler for "${event.type}"` } as const);
          await tx.webhookInbox.update({
            where: { id: inboxId },
            data: { status: outcome.status, note: outcome.note, attempts: ctx.attempt, processedAt: new Date() },
          });
          return outcome;
        },
        { timeout: 15_000 },
      );
    } catch (err) {
      const dead = ctx.final || err instanceof UnrecoverableError;
      const note = (err as Error).message.slice(0, 500);
      await this.prisma.webhookInbox
        .update({ where: { id: inboxId }, data: { attempts: ctx.attempt, note, status: dead ? 'dead' : 'received' } })
        .catch(() => undefined);
      if (dead) this.logger.error(`Webhook ${inboxId} is dead after ${ctx.attempt} attempt(s): ${note}`);
      throw err;
    }
  }

  private async apply(tx: Prisma.TransactionClient, snap: SubscriptionSnapshot): Promise<Outcome> {
    const provider = this.provider.name;
    // Lock our copy: two events for one subscription are applied one after the other, never interleaved.
    const [current] = await tx.$queryRaw<{ id: string; status: SubscriptionSnapshot['status']; providerUpdatedAt: Date; firstChargedAt: Date | null }[]>`
      SELECT id, status, "providerUpdatedAt", "firstChargedAt" FROM "Subscription"
      WHERE provider = ${provider} AND "providerRef" = ${snap.ref} FOR UPDATE`;
    const checkoutId = snap.checkoutId && (await tx.checkout.count({ where: { id: snap.checkoutId } })) ? snap.checkoutId : null;

    // Only a state we apply may touch the customer: a stale event must not overwrite a newer email.
    const upsertCustomer = (s: SubscriptionSnapshot) =>
      tx.customer.upsert({
        where: { provider_providerRef: { provider, providerRef: s.customerRef } },
        create: { provider, providerRef: s.customerRef, email: s.email },
        update: { email: s.email },
      });

    if (!current) {
      // Nothing to lock yet: two first events for one subscription race to insert it. The loser hits the unique
      // (provider, providerRef), its transaction rolls back and the job is retried; it then finds the row and is
      // ordered by providerUpdatedAt like any other event.
      const customer = await upsertCustomer(snap);
      // Whatever arrives first creates it, even if it is not "created": with out-of-order delivery it may be newer.
      await tx.subscription.create({
        data: {
          provider,
          providerRef: snap.ref,
          customerId: customer.id,
          checkoutId,
          planId: snap.planId,
          status: snap.status,
          currentPeriodEnd: snap.currentPeriodEnd,
          providerUpdatedAt: snap.updatedAt,
          // Active from the start: charged at checkout (no trial). A/B results count it as paid.
          firstChargedAt: snap.status === 'active' ? snap.updatedAt : null,
        },
      });
      await this.completeCheckout(tx, checkoutId);
      return { status: 'processed', note: `Created as ${snap.status}` };
    }

    if (snap.updatedAt <= current.providerUpdatedAt) {
      return { status: 'ignored', note: `Stale: provider state of ${snap.updatedAt.toISOString()} is not newer than ours` };
    }
    let next = snap;
    if (!canTransition(current.status, snap.status)) {
      // The event contradicts what we know. Do not guess: ask the provider for its current state.
      const fresh = await this.provider.fetchSubscription(snap.ref);
      if (!fresh || fresh.updatedAt <= current.providerUpdatedAt || !canTransition(current.status, fresh.status)) {
        this.logger.warn(`Subscription ${snap.ref}: invalid transition ${current.status} → ${snap.status} not applied`);
        return { status: 'ignored', note: `Invalid transition ${current.status} → ${snap.status}` };
      }
      next = fresh;
    }
    await upsertCustomer(next);
    await tx.subscription.update({
      where: { id: current.id },
      data: {
        status: next.status,
        planId: next.planId,
        currentPeriodEnd: next.currentPeriodEnd,
        providerUpdatedAt: next.updatedAt,
        // The first time it is active (a trial converted): kept when it later lapses or is canceled.
        firstChargedAt: current.firstChargedAt ?? (next.status === 'active' ? next.updatedAt : null),
      },
    });
    await this.completeCheckout(tx, checkoutId);
    return { status: 'processed', note: `${current.status} → ${next.status}` };
  }

  private async completeCheckout(tx: Prisma.TransactionClient, checkoutId: string | null) {
    if (!checkoutId) return;
    await tx.checkout.updateMany({ where: { id: checkoutId, status: 'open' }, data: { status: 'completed', completedAt: new Date() } });
  }
}
