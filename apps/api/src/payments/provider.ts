import type { IncomingHttpHeaders } from 'node:http';
import type { Plan, SubscriptionStatus } from '@funnel-lab/contracts';

/**
 * The only door to a payment provider (ADR-004). Checkout, webhooks and the worker talk to this interface, so
 * FakeProvider, Paddle or Stripe are interchangeable: an adapter maps the provider's API and webhook format to these types.
 */
export interface PaymentProvider {
  readonly name: string;
  /** Creates a hosted checkout page for one plan. */
  createCheckout(input: CreateCheckoutInput): Promise<{ ref: string; url: string }>;
  /** Checks the signature and timestamp of a webhook. Throws WebhookRejected; never trusts an unsigned body. */
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, now?: Date): VerifiedWebhook;
  /** Maps a stored, verified payload to our event. Throws if it cannot be understood: that is permanent, not retried. */
  parseEvent(payload: unknown): ProviderEvent;
  /** The provider's current view of a subscription, for when a webhook makes no sense on its own. */
  fetchSubscription(ref: string): Promise<SubscriptionSnapshot | null>;
}

export const PAYMENT_PROVIDER = Symbol('PaymentProvider');

export interface CreateCheckoutInput {
  checkoutId: string;
  email: string;
  plan: Pick<Plan, 'id' | 'title' | 'priceCents' | 'currency' | 'interval' | 'trialDays'>;
  successUrl: string;
  cancelUrl: string;
}

export interface VerifiedWebhook {
  eventId: string;
  type: string;
  payload: unknown;
}

/** Providers send the whole subscription with every event, so we apply states, not deltas. */
export interface SubscriptionSnapshot {
  ref: string;
  customerRef: string;
  email: string;
  status: SubscriptionStatus;
  planId: string;
  currentPeriodEnd: Date;
  /** Our Checkout id, passed through the provider as metadata (Paddle: custom_data). */
  checkoutId?: string;
  /** When the provider last changed it: orders events that arrive out of order. */
  updatedAt: Date;
}

export interface ProviderEvent {
  type: string;
  /** null for event types we do not handle (they are stored and marked ignored). */
  subscription: SubscriptionSnapshot | null;
}

/** Signature missing, wrong or expired: 401. */
export class WebhookRejected extends Error {}
/** Correctly signed, but not an event at all: 400. */
export class WebhookMalformed extends Error {}
