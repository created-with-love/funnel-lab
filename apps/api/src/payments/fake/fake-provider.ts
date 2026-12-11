import { Inject, Injectable } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { SubscriptionStatus } from '@funnel-lab/contracts';
import { ENV, type Env } from '../../config/env';
import { WebhookMalformed, WebhookRejected, type CreateCheckoutInput, type PaymentProvider, type ProviderEvent, type SubscriptionSnapshot } from '../provider';
import { FakeProviderService, fakeSignature } from './fake-provider.service';

/** Webhooks older (or newer) than this are rejected: a captured request cannot be replayed later. */
const TOLERANCE_S = 300;

const Envelope = z.object({ event_id: z.string().min(1).max(100), event_type: z.string().min(1).max(100) });
const SubscriptionData = z.object({
  id: z.string(),
  customer_id: z.string(),
  customer_email: z.string(),
  status: SubscriptionStatus,
  plan_id: z.string(),
  current_period_end: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  custom_data: z.object({ checkout_id: z.uuid().optional() }).loose().optional(),
});
const SUBSCRIPTION_EVENTS = new Set(['subscription.created', 'subscription.updated', 'subscription.canceled']);

const snapshot = (d: z.infer<typeof SubscriptionData>): SubscriptionSnapshot => ({
  ref: d.id,
  customerRef: d.customer_id,
  email: d.customer_email,
  status: d.status,
  planId: d.plan_id,
  currentPeriodEnd: new Date(d.current_period_end),
  checkoutId: d.custom_data?.checkout_id,
  updatedAt: new Date(d.updated_at),
});

/** The adapter: maps FakeProvider's API and webhook format to PaymentProvider. A Paddle adapter would look the same. */
@Injectable()
export class FakeProvider implements PaymentProvider {
  readonly name = 'fake';

  constructor(
    private readonly remote: FakeProviderService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  createCheckout(input: CreateCheckoutInput) {
    return this.remote.createSession(input);
  }

  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, now = new Date()) {
    const header = headers['fake-signature'];
    const parts = Object.fromEntries(
      (typeof header === 'string' ? header : '').split(';').map((p) => p.split('=') as [string, string]),
    );
    const timestamp = Number(parts['ts']);
    if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(parts['h1'] ?? '')) throw new WebhookRejected('Missing or malformed signature');
    if (Math.abs(now.getTime() / 1000 - timestamp) > TOLERANCE_S) throw new WebhookRejected('Signature timestamp outside tolerance');
    const expected = Buffer.from(fakeSignature(this.env.FAKE_PROVIDER_SECRET, timestamp, rawBody), 'hex');
    if (!timingSafeEqual(expected, Buffer.from(parts['h1']!, 'hex'))) throw new WebhookRejected('Invalid signature');

    // Only after the signature: the body is trusted bytes from the provider from here on.
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new WebhookMalformed('Body is not JSON');
    }
    const envelope = Envelope.safeParse(payload);
    // Signed but without an event id there is nothing to store once and deduplicate: refuse it (400), the provider's
    // dashboard shows the failed delivery. Events that have an id but a body we cannot understand are stored as dead.
    if (!envelope.success) throw new WebhookMalformed('Not a webhook event');
    return { eventId: envelope.data.event_id, type: envelope.data.event_type, payload };
  }

  parseEvent(payload: unknown): ProviderEvent {
    const { event_type: type } = Envelope.parse(payload);
    if (!SUBSCRIPTION_EVENTS.has(type)) return { type, subscription: null };
    const { data } = z.object({ data: SubscriptionData }).parse(payload);
    return { type, subscription: snapshot(data) };
  }

  async fetchSubscription(ref: string) {
    const sub = await this.remote.subscription(ref);
    return sub ? snapshot(SubscriptionData.parse(FakeProviderService.payload('', sub).data)) : null;
  }
}
