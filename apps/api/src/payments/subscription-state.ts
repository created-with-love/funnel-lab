import type { SubscriptionStatus } from '@funnel-lab/contracts';

/**
 * Subscription state machine (ADR-003).
 *
 *   trialing ──► active ◄──► past_due
 *       │          │            │
 *       └──────────┴────► canceled (terminal)
 *
 * Staying in the same state is allowed: a renewal moves `currentPeriodEnd` without changing the status.
 * Anything else (canceled → active, active → trialing) is a bug or a forged/misordered event: it is not applied.
 */
const ALLOWED: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  trialing: ['trialing', 'active', 'past_due', 'canceled'],
  active: ['active', 'past_due', 'canceled'],
  past_due: ['past_due', 'active', 'canceled'],
  canceled: ['canceled'],
};

export const canTransition = (from: SubscriptionStatus, to: SubscriptionStatus) => ALLOWED[from].includes(to);

/** While the provider retries a failed payment, the customer keeps access for a few days (dunning grace). */
export const PAST_DUE_GRACE_MS = 3 * 24 * 3600_000;
/** A renewal is charged at period end and its webhook arrives a bit later: no access gap in between. */
export const RENEWAL_GRACE_MS = 24 * 3600_000;

/**
 * Entitlement: may this customer use the product now?
 * - trialing / active: until the period ends, plus a day for the renewal webhook to arrive;
 * - past_due: three days after the period ends, while the provider retries the card;
 * - canceled: exactly until the end of the period that was paid for.
 */
export function hasAccess(sub: { status: SubscriptionStatus; currentPeriodEnd: Date }, now = new Date()): boolean {
  const grace = { trialing: RENEWAL_GRACE_MS, active: RENEWAL_GRACE_MS, past_due: PAST_DUE_GRACE_MS, canceled: 0 }[sub.status];
  return sub.currentPeriodEnd.getTime() + grace > now.getTime();
}
