import { chiSquareSurvival, normalCdf, normalQuantile } from './distributions';

export interface Arm {
  /** Visitors who saw the variant (exposures). */
  visitors: number;
  /** Of them, how many converted. */
  conversions: number;
}

export interface Comparison {
  /** treatment rate − control rate (absolute, e.g. 0.012 = +1.2 percentage points). */
  diff: number;
  /** Two-sided confidence interval for `diff`. */
  ci: [number, number];
  /** Two-sided p-value of the pooled two-proportion z-test. */
  pValue: number;
}

const rate = (a: Arm) => (a.visitors > 0 ? a.conversions / a.visitors : 0);

/**
 * Two-proportion z-test: is the treatment's conversion rate different from the control's?
 * The p-value uses the pooled standard error (null hypothesis: equal rates); the interval uses the unpooled one.
 */
export function compare(control: Arm, treatment: Arm, confidence = 0.95): Comparison | null {
  if (control.visitors === 0 || treatment.visitors === 0) return null;
  const p1 = rate(control);
  const p2 = rate(treatment);
  const diff = p2 - p1;
  const pooled = (control.conversions + treatment.conversions) / (control.visitors + treatment.visitors);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / control.visitors + 1 / treatment.visitors));
  const pValue = sePooled === 0 ? 1 : 2 * (1 - normalCdf(Math.abs(diff) / sePooled));
  const se = Math.sqrt((p1 * (1 - p1)) / control.visitors + (p2 * (1 - p2)) / treatment.visitors);
  const z = normalQuantile(1 - (1 - confidence) / 2);
  return { diff, ci: [diff - z * se, diff + z * se], pValue: Math.min(1, pValue) };
}

/**
 * Sample ratio mismatch: do the observed visitor counts match the planned split? Chi-square goodness of fit.
 * A tiny p-value (< 0.001) means the assignment or the tracking is broken (bots, a redirect that loses one arm,
 * a consent banner that behaves differently per variant) and the results cannot be trusted, however good they look.
 */
export function srm(observed: readonly number[], weights: readonly number[]): { chiSquare: number; pValue: number } {
  const total = observed.reduce((a, b) => a + b, 0);
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (total === 0 || observed.length < 2) return { chiSquare: 0, pValue: 1 };
  const chiSquare = observed.reduce((sum, o, i) => {
    const expected = (total * weights[i]!) / weightSum;
    return sum + (o - expected) ** 2 / expected;
  }, 0);
  return { chiSquare, pValue: chiSquareSurvival(chiSquare, observed.length - 1) };
}

/**
 * Visitors needed per variant to detect a relative lift of `mde` (0.1 = +10 %) over `baseline` with the given
 * significance and power (two-sided, equal split). Decided before the test: stopping as soon as p < 0.05
 * ("peeking") inflates false positives, so the dashboard shows progress against this number.
 */
export function sampleSizePerVariant(baseline: number, mde: number, alpha = 0.05, power = 0.8): number {
  if (baseline <= 0 || baseline >= 1 || mde <= 0) return Infinity;
  const p1 = baseline;
  const p2 = Math.min(0.9999, baseline * (1 + mde));
  const zA = normalQuantile(1 - alpha / 2);
  const zB = normalQuantile(power);
  const pBar = (p1 + p2) / 2;
  const n = (zA * Math.sqrt(2 * pBar * (1 - pBar)) + zB * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p2 - p1) ** 2;
  return Math.ceil(n);
}
