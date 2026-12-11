import { describe, expect, it } from 'vitest';
import { canTransition, hasAccess, PAST_DUE_GRACE_MS, RENEWAL_GRACE_MS } from '../src/payments/subscription-state';

describe('subscription state machine', () => {
  it.each([
    ['trialing', 'active', true],
    ['trialing', 'canceled', true],
    ['active', 'past_due', true],
    ['past_due', 'active', true],
    ['active', 'active', true], // renewal
    ['active', 'trialing', false],
    ['past_due', 'trialing', false],
    ['canceled', 'active', false],
    ['canceled', 'trialing', false],
  ] as const)('%s → %s: %s', (from, to, allowed) => {
    expect(canTransition(from, to)).toBe(allowed);
  });

  it('access: until the period ends (plus time for the renewal webhook); past due gets dunning grace; canceled keeps what was paid for', () => {
    const now = new Date('2026-12-11T12:00:00Z');
    const ended = new Date(now.getTime() - 1000);
    const future = new Date(now.getTime() + 1000);
    expect(hasAccess({ status: 'active', currentPeriodEnd: future }, now)).toBe(true);
    expect(hasAccess({ status: 'active', currentPeriodEnd: ended }, now)).toBe(true); // renewal webhook on its way
    expect(hasAccess({ status: 'active', currentPeriodEnd: new Date(now.getTime() - RENEWAL_GRACE_MS - 1) }, now)).toBe(false);
    expect(hasAccess({ status: 'canceled', currentPeriodEnd: future }, now)).toBe(true);
    expect(hasAccess({ status: 'canceled', currentPeriodEnd: ended }, now)).toBe(false);
    expect(hasAccess({ status: 'past_due', currentPeriodEnd: ended }, now)).toBe(true);
    expect(hasAccess({ status: 'past_due', currentPeriodEnd: new Date(now.getTime() - PAST_DUE_GRACE_MS - 1) }, now)).toBe(false);
  });
});
