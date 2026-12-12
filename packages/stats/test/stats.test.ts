import { describe, expect, it } from 'vitest';
import { bucket, chiSquareSurvival, compare, hash32, normalCdf, normalQuantile, pickByWeight, sampleSizePerVariant, srm } from '../src';

describe('distributions (checked against statistical tables)', () => {
  it('normal CDF and quantile', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 6);
    expect(normalCdf(-2.575829)).toBeCloseTo(0.005, 6);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.8)).toBeCloseTo(0.841621, 5);
    expect(normalQuantile(0.001)).toBeCloseTo(-3.090232, 5);
  });

  it('chi-square survival', () => {
    expect(chiSquareSurvival(3.841459, 1)).toBeCloseTo(0.05, 5);
    expect(chiSquareSurvival(10.827566, 1)).toBeCloseTo(0.001, 5);
    expect(chiSquareSurvival(5.991465, 2)).toBeCloseTo(0.05, 5);
    expect(chiSquareSurvival(16.266236, 3)).toBeCloseTo(0.001, 5);
    expect(chiSquareSurvival(0, 1)).toBe(1);
  });
});

describe('two-proportion z-test', () => {
  it('matches a textbook example', () => {
    // 200/1000 vs 250/1000: pooled se ≈ 0.01867, z ≈ 2.678, p ≈ 0.0074; Newcombe 95 % CI ≈ [1.34 pp, 8.65 pp].
    const r = compare({ visitors: 1000, conversions: 200 }, { visitors: 1000, conversions: 250 })!;
    expect(r.diff).toBeCloseTo(0.05, 10);
    expect(r.pValue).toBeCloseTo(0.0074, 4);
    expect(r.ci[0]).toBeCloseTo(0.0134, 3);
    expect(r.ci[1]).toBeCloseTo(0.0865, 3);
  });

  it('no difference → p = 1; no data → no answer', () => {
    expect(compare({ visitors: 500, conversions: 50 }, { visitors: 500, conversions: 50 })!.pValue).toBeCloseTo(1, 6);
    expect(compare({ visitors: 0, conversions: 0 }, { visitors: 10, conversions: 1 })).toBeNull();
    expect(compare({ visitors: 10, conversions: 0 }, { visitors: 10, conversions: 0 })!.pValue).toBe(1);
  });

  it('small samples: no false alarm at 0 sales, and the interval agrees with the test', () => {
    // 0/10 vs 3/10: an unpooled error shrinks at 0 sales and would call this significant (p ≈ 0.04). It is not.
    const zero = compare({ visitors: 10, conversions: 0 }, { visitors: 10, conversions: 3 })!;
    expect(zero.pValue).toBeGreaterThan(0.05);
    expect(zero.ci[0]).toBeLessThan(0);
    for (const [c, t] of [[1, 5], [2, 7], [0, 3], [3, 9], [1, 4]] as const) {
      const r = compare({ visitors: 10, conversions: c }, { visitors: 10, conversions: t })!;
      expect(r.ci[0] > 0 || r.ci[1] < 0).toBe(r.pValue < 0.05);
    }
  });

  it('the interval stays within ±100 pp, also when both rates are certain', () => {
    const r = compare({ visitors: 3, conversions: 0 }, { visitors: 3, conversions: 2 })!;
    expect(r.ci[0]).toBeGreaterThanOrEqual(-1);
    expect(r.ci[1]).toBeLessThanOrEqual(1);
    const all = compare({ visitors: 10, conversions: 0 }, { visitors: 10, conversions: 10 })!;
    expect(all.pValue).toBeLessThan(0.001);
    expect(all.ci[1]).toBe(1);
    expect(all.ci[0]).toBeGreaterThan(0.5); // Wilson-based: not a zero-width interval at 0/n and n/n
  });
});

describe('sample ratio mismatch', () => {
  it('a fair split passes, a broken one is flagged', () => {
    expect(srm([5020, 4980], [50, 50]).pValue).toBeGreaterThan(0.5);
    // 5200 vs 4800 on a planned 50/50: χ² = 16, p ≈ 0.00006.
    const broken = srm([5200, 4800], [50, 50]);
    expect(broken.chiSquare).toBeCloseTo(16, 10);
    expect(broken.pValue).toBeLessThan(0.001);
    expect(srm([7000, 3000], [70, 30]).pValue).toBeCloseTo(1, 10);
  });
});

describe('sample size', () => {
  it('matches standard calculators', () => {
    // Baseline 10 %, +20 % relative (→ 12 %), α 0.05, power 0.8: ≈ 3841 per variant.
    expect(sampleSizePerVariant(0.1, 0.2)).toBeGreaterThan(3800);
    expect(sampleSizePerVariant(0.1, 0.2)).toBeLessThan(3900);
    expect(sampleSizePerVariant(0.1, 0.4)).toBeLessThan(sampleSizePerVariant(0.1, 0.2));
    expect(sampleSizePerVariant(0, 0.2)).toBe(Infinity);
  });
});

describe('bucketing', () => {
  it('is deterministic, independent per experiment, and follows the weights', () => {
    expect(bucket('visitor-1', 'exp-a')).toBe(bucket('visitor-1', 'exp-a'));
    expect(hash32('a')).not.toBe(hash32('b'));
    const counts = [0, 0];
    let sameInOther = 0;
    for (let i = 0; i < 20_000; i++) {
      const v = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`; // similar ids, the hard case
      const arm = pickByWeight(bucket(v, 'exp-a'), [{ weight: 30 }, { weight: 70 }]);
      counts[arm]!++;
      if (arm === pickByWeight(bucket(v, 'exp-b'), [{ weight: 30 }, { weight: 70 }])) sameInOther++;
    }
    expect(counts[0]! / 20_000).toBeCloseTo(0.3, 1.5);
    // The split itself must pass the SRM check, or the bucketing would trip our own alarm.
    expect(srm(counts, [30, 70]).pValue).toBeGreaterThan(0.001);
    // Independent experiments: agreement ≈ 0.3² + 0.7² = 58 %, not 100 %.
    expect(sameInOther / 20_000).toBeCloseTo(0.58, 1.5);
  });

  it('edges of the weight ranges', () => {
    const v = [{ weight: 50 }, { weight: 50 }];
    expect(pickByWeight(0, v)).toBe(0);
    expect(pickByWeight(4999, v)).toBe(0);
    expect(pickByWeight(5000, v)).toBe(1);
    expect(pickByWeight(9999, v)).toBe(1);
  });
});
