import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, randomBytes } from 'node:crypto';
import type { FakeSessionView } from '@funnel-lab/contracts';
import { ENV, type Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { OutboxService } from '../../outbox/outbox.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { CreateCheckoutInput } from '../provider';

const DAY_MS = 24 * 3600_000;
const INTERVAL_DAYS = { week: 7, month: 30, year: 365 } as const;
type Interval = keyof typeof INTERVAL_DAYS;

export type FakeAction = 'renew' | 'payment_failed' | 'recover' | 'cancel';
type FakeSubscription = Awaited<ReturnType<PrismaService['fakeProviderSubscription']['findUniqueOrThrow']>>;

/** HMAC-SHA256 over "timestamp:" + the exact body bytes. */
export const fakeSignature = (secret: string, timestamp: number, body: string | Buffer) =>
  createHmac('sha256', secret).update(`${timestamp}:`).update(body).digest('hex');

const ref = (prefix: string) => `${prefix}_${randomBytes(12).toString('hex')}`;

/**
 * A pretend payment provider (ADR-004): hosted checkout sessions, subscriptions with a lifecycle, and signed
 * webhooks delivered asynchronously with retries. It runs inside our process for convenience, but our payment code
 * only reaches it the way it would reach Paddle: through the PaymentProvider adapter and over HTTP webhooks.
 */
@Injectable()
export class FakeProviderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async createSession(input: CreateCheckoutInput): Promise<{ ref: string; url: string }> {
    const id = ref('fps');
    await this.prisma.fakeProviderSession.create({
      data: {
        id,
        email: input.email,
        planId: input.plan.id,
        planTitle: input.plan.title,
        amountCents: input.plan.priceCents,
        currency: input.plan.currency,
        interval: input.plan.interval,
        trialDays: input.plan.trialDays,
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
        metadata: { checkout_id: input.checkoutId },
      },
    });
    return { ref: id, url: `${this.env.APP_URL}/pay/fake/${id}` };
  }

  async session(id: string): Promise<FakeSessionView> {
    const s = await this.prisma.fakeProviderSession.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Checkout session not found');
    const { planTitle, amountCents, currency, interval, trialDays, email, cancelUrl } = s;
    return { id, planTitle, amountCents, currency, interval, trialDays, email, cancelUrl, status: s.status as FakeSessionView['status'] };
  }

  /**
   * The visitor pressed a test card. Pressing it again (double click, back button) changes nothing.
   * The "paid" state and its webhook are written in one transaction (outbox), so a payment can never exist without
   * the webhook that reports it, even if Redis fails at that moment.
   */
  async complete(id: string, outcome: 'paid' | 'declined'): Promise<{ redirectUrl: string }> {
    const { session } = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.fakeProviderSession.updateMany({ where: { id, status: 'open' }, data: { status: outcome } });
      const session = await tx.fakeProviderSession.findUnique({ where: { id } });
      if (!session) throw new NotFoundException('Checkout session not found');
      if (count === 0 || outcome === 'declined') return { session, sub: null };
      const now = new Date();
      const days = session.trialDays > 0 ? session.trialDays : INTERVAL_DAYS[session.interval as Interval];
      const sub = await tx.fakeProviderSubscription.create({
        data: {
          id: ref('fsub'),
          // One customer per email, like providers that de-duplicate customers.
          customerId: `fcus_${createHmac('sha256', 'customer').update(session.email).digest('hex').slice(0, 24)}`,
          email: session.email,
          sessionId: id,
          planId: session.planId,
          interval: session.interval,
          status: session.trialDays > 0 ? 'trialing' : 'active',
          currentPeriodEnd: new Date(now.getTime() + days * DAY_MS),
          metadata: session.metadata ?? {},
          updatedAt: now,
        },
      });
      await this.emit(tx, 'subscription.created', sub);
      return { session, sub };
    });
    return { redirectUrl: session.status === 'paid' ? session.successUrl : `${session.cancelUrl}?payment=declined` };
  }

  /** Lifecycle events a real provider produces on its own schedule (renewals, failed cards, cancellations). */
  async advance(id: string, action: FakeAction): Promise<FakeSubscription> {
    return this.prisma.$transaction(async (tx) => {
      // Locked: two changes at once get strictly increasing updatedAt, so neither of their webhooks looks stale.
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FakeProviderSubscription" WHERE id = ${id} FOR UPDATE`;
      const sub = locked && (await tx.fakeProviderSubscription.findUnique({ where: { id } }));
      if (!sub) throw new NotFoundException('Subscription not found');
      if (sub.status === 'canceled') throw new ConflictException('Subscription is canceled');
      const now = new Date();
      const period = INTERVAL_DAYS[sub.interval as Interval] * DAY_MS;
      const change = {
        renew: { status: 'active', currentPeriodEnd: new Date(Math.max(now.getTime(), sub.currentPeriodEnd.getTime()) + period) },
        payment_failed: { status: 'past_due' },
        recover: { status: 'active', currentPeriodEnd: new Date(now.getTime() + period) },
        cancel: { status: 'canceled' },
      }[action];
      if (action === 'recover' && sub.status !== 'past_due') throw new ConflictException('Only a past-due subscription can recover');
      // updatedAt strictly increases, so two changes within one millisecond still order correctly.
      const updatedAt = new Date(Math.max(now.getTime(), sub.updatedAt.getTime() + 1));
      const next = await tx.fakeProviderSubscription.update({ where: { id }, data: { ...change, updatedAt } });
      await this.emit(tx, action === 'cancel' ? 'subscription.canceled' : 'subscription.updated', next);
      return next;
    });
  }

  subscription(id: string) {
    return this.prisma.fakeProviderSubscription.findUnique({ where: { id } });
  }

  /** The webhook body, in the provider's own format (snake_case, like Paddle). */
  static payload(type: string, sub: FakeSubscription) {
    return {
      event_id: ref('evt'),
      event_type: type,
      occurred_at: new Date().toISOString(),
      data: {
        id: sub.id,
        customer_id: sub.customerId,
        customer_email: sub.email,
        status: sub.status,
        plan_id: sub.planId,
        current_period_end: sub.currentPeriodEnd.toISOString(),
        updated_at: sub.updatedAt.toISOString(),
        custom_data: sub.metadata,
      },
    };
  }

  private async emit(tx: Prisma.TransactionClient, type: string, sub: FakeSubscription) {
    const event = FakeProviderService.payload(type, sub);
    // Chaos mode: what real providers do on a bad day. Each event twice (and each copy delayed at random, see deliver).
    const copies = this.env.FAKE_PROVIDER_CHAOS ? 2 : 1;
    for (let i = 0; i < copies; i++) await this.outbox.add(tx, 'fake-provider.deliver', { event });
  }

  /** Signs and POSTs one webhook. A non-2xx answer throws, so BullMQ retries it with backoff. */
  async deliver(event: Record<string, unknown>) {
    // Chaos mode: a random delay per copy, so copies and consecutive events overtake each other.
    if (this.env.FAKE_PROVIDER_CHAOS) await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3000)));
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const res = await fetch(this.env.FAKE_PROVIDER_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Fake-Signature': `ts=${timestamp};h1=${fakeSignature(this.env.FAKE_PROVIDER_SECRET, timestamp, body)}` },
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Webhook endpoint answered ${res.status}`);
  }
}
