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

/** Wilson score interval for one rate: stays inside [0, 1] and behaves at 0/n and n/n, unlike rate ± z·se. */
function wilson(a: Arm, z: number): [number, number] {
  const n = a.visitors;
  const p = rate(a);
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z / (1 + (z * z) / n)) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [centre - half, centre + half];
}

/**
 * Is the treatment's conversion rate different from the control's?
 * - p-value: the pooled two-proportion z-test (score test). Under "no difference" both groups share one rate, so
 *   that is the standard error to test against. (An unpooled one shrinks when a group has 0 sales and calls
 *   0/10 vs 3/10 significant; a reviewer caught that.)
 * - Interval: Newcombe's hybrid score interval, built from each group's Wilson interval. It stays within ±100 pp and
 *   keeps its coverage on small samples and rates near 0, where the textbook diff ± z·se does not. It is close to
 *   the test's verdict, though on borderline small samples the two can differ slightly: they answer different
 *   questions (how big vs whether at all).
 */
export function compare(control: Arm, treatment: Arm, confidence = 0.95): Comparison | null {
  if (control.visitors === 0 || treatment.visitors === 0) return null;
  const p1 = rate(control);
  const p2 = rate(treatment);
  const diff = p2 - p1;
  const pooled = (control.conversions + treatment.conversions) / (control.visitors + treatment.visitors);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / control.visitors + 1 / treatment.visitors));
  const pValue = se === 0 ? 1 : 2 * (1 - normalCdf(Math.abs(diff) / se));
  const z = normalQuantile(1 - (1 - confidence) / 2);
  const [l1, u1] = wilson(control, z);
  const [l2, u2] = wilson(treatment, z);
  const lower = diff - Math.sqrt((p2 - l2) ** 2 + (u1 - p1) ** 2);
  const upper = diff + Math.sqrt((u2 - p2) ** 2 + (p1 - l1) ** 2);
  return { diff, ci: [Math.max(-1, lower), Math.min(1, upper)], pValue: Math.min(1, pValue) };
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
