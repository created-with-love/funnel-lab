import { describe, expect, it } from 'vitest';
import { compareRevenue, revenueSampleSize } from '../src';

const sample = (n: number, payers: number, amount = 1000) => ({ n, values: Array.from({ length: payers }, () => amount) });

describe('revenue per visitor', () => {
  it('a clear lift has an interval above zero; equal groups have one around zero', () => {
    const lift = compareRevenue(sample(2000, 40), sample(2000, 90))!;
    expect(lift.diff).toBeCloseTo(25, 5); // 90 000 / 2000 − 40 000 / 2000 cents per visitor
    expect(lift.ci[0]).toBeGreaterThan(0);
    expect(lift.pValue).toBeLessThan(0.01);
    const same = compareRevenue(sample(2000, 50), sample(2000, 50))!;
    expect(same.ci[0]).toBeLessThan(0);
    expect(same.ci[1]).toBeGreaterThan(0);
    expect(same.pValue).toBeGreaterThan(0.3);
  });

  it('is deterministic for a seed and fast on large groups (binomial shortcut)', () => {
    const a = sample(1_000_000, 3000, 999);
    const b = sample(1_000_000, 3300, 999);
    const started = Date.now();
    const first = compareRevenue(a, b, { seed: 7 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(compareRevenue(a, b, { seed: 7 })).toEqual(first);
    // Close to the normal approximation for a difference of two rates × price.
    const se = 999 * Math.sqrt((0.003 * 0.997) / 1e6 + (0.0033 * 0.9967) / 1e6);
    expect(first!.ci[1] - first!.ci[0]).toBeGreaterThan(2 * 1.96 * se * 0.85);
    expect(first!.ci[1] - first!.ci[0]).toBeLessThan(2 * 1.96 * se * 1.15);
  });

  it('mixed prices: the per-amount shortcut matches the mean and stays fast with many payers', () => {
    const many = (n: number, k: number) => ({ n, values: Array.from({ length: k }, (_, i) => [699, 1999, 7999][i % 3]!) });
    const started = Date.now();
    const r = compareRevenue(many(1_000_000, 20_000), many(1_000_000, 21_000))!;
    expect(Date.now() - started).toBeLessThan(300);
    expect(r.ci[0]).toBeLessThan(r.diff);
    expect(r.ci[1]).toBeGreaterThan(r.diff);
  });

  it('nothing to compare yet: no visitors → null, no revenue → zero difference', () => {
    expect(compareRevenue(sample(0, 0), sample(10, 1))).toBeNull();
    expect(compareRevenue(sample(10, 0), sample(10, 0))).toEqual({ diff: 0, ci: [0, 0], pValue: 1 });
    expect(revenueSampleSize(sample(100, 0), 0.2)).toBe(Infinity);
    expect(revenueSampleSize(sample(1000, 50), 0.2)).toBeGreaterThan(1000);
  });
});
