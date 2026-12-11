import { z } from 'zod';
import { MAX_INT4 } from './strings';

/**
 * Payments as the browser sees them (docs/architecture.md → "Оплата"). The provider behind them is hidden by the
 * API's PaymentProvider interface (ADR-004).
 */

/** Sent from the paywall. The `Idempotency-Key` header makes a double click or a retry return the same checkout. */
export const CheckoutRequest = z.object({
  funnelId: z.uuid(),
  version: z.number().int().min(1).max(MAX_INT4),
  planId: z.string().regex(/^[a-z0-9-]{1,40}$/),
  email: z.email().max(254),
  /** Only when the visitor allowed analytics: links the purchase to their funnel path. */
  visitorId: z.uuid().optional(),
});
export type CheckoutRequest = z.infer<typeof CheckoutRequest>;

export const IdempotencyKeyHeader = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/, 'Idempotency-Key must be 8–100 characters: letters, digits, _ or -');

export const CheckoutCreated = z.object({ checkoutId: z.uuid(), url: z.string() });
export type CheckoutCreated = z.infer<typeof CheckoutCreated>;

export const SubscriptionStatus = z.enum(['trialing', 'active', 'past_due', 'canceled']);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatus>;

/** What the thank-you page polls. No personal data: the checkout id is the only key, and it is random. */
export const CheckoutState = z.object({
  status: z.enum(['open', 'completed']),
  planId: z.string(),
  subscription: z
    .object({ status: SubscriptionStatus, currentPeriodEnd: z.iso.datetime(), access: z.boolean() })
    .nullable(),
});
export type CheckoutState = z.infer<typeof CheckoutState>;

/** FakeProvider's hosted checkout page (apps/web/app/pay/fake). Stands in for Paddle's or Stripe's page. */
export const FakeSessionView = z.object({
  id: z.string(),
  planTitle: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  interval: z.string(),
  trialDays: z.number().int(),
  email: z.string(),
  status: z.enum(['open', 'paid', 'declined']),
  cancelUrl: z.string(),
});
export type FakeSessionView = z.infer<typeof FakeSessionView>;

export const FakePaymentOutcome = z.object({ outcome: z.enum(['paid', 'declined']) });
export type FakePaymentOutcome = z.infer<typeof FakePaymentOutcome>;
