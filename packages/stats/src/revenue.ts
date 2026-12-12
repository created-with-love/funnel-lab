import { normalQuantile } from './distributions';
import type { Comparison } from './ab';

/**
 * Revenue per visitor of one group. Most visitors pay nothing, so a group is its size plus the non-zero amounts:
 * `n` visitors, of whom `values.length` paid `values[i]` (any unit, e.g. cents).
 */
export interface RevenueSample {
  n: number;
  values: readonly number[];
}

const mean = (s: RevenueSample) => (s.n > 0 ? s.values.reduce((a, b) => a + b, 0) / s.n : 0);

/** Seeded generator (mulberry32): the same data gives the same interval on every page load. */
function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(lambda: number, random: () => number) {
  const limit = Math.exp(-lambda);
  let k = 0;
  for (let p = random(); p > limit; p *= random()) k++;
  return k;
}

/** How many of `n` draws land on a payer (probability p): exact when small, Poisson / normal approximations when not. */
function binomial(n: number, p: number, random: () => number) {
  if (p <= 0) return 0;
  if (p >= 1) return n;
  if (n <= 1000) {
    let k = 0;
    for (let i = 0; i < n; i++) if (random() < p) k++;
    return k;
  }
  if (n * p < 30) return Math.min(n, poisson(n * p, random));
  if (n * (1 - p) < 30) return Math.max(0, n - poisson(n * (1 - p), random));
  // Box–Muller
  const z = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return Math.min(n, Math.max(0, Math.round(n * p + z * Math.sqrt(n * p * (1 - p)))));
}

/** A group as distinct amounts and how many visitors paid each: payments are a few plan prices. */
type Grouped = { n: number; amounts: number[]; counts: number[] };

function group(s: RevenueSample): Grouped {
  const byAmount = new Map<number, number>();
  for (const v of s.values) byAmount.set(v, (byAmount.get(v) ?? 0) + 1);
  return { n: s.n, amounts: [...byAmount.keys()], counts: [...byAmount.values()] };
}

/**
 * One bootstrap resample's mean. Drawing n visitors with replacement is a multinomial over the distinct amounts
 * (and "paid nothing"): one binomial per amount, conditioned on the draws left. O(distinct amounts), not O(visitors).
 */
function resampledMean(g: Grouped, random: () => number) {
  let left = g.n;
  let rest = 1; // probability mass not yet drawn from
  let sum = 0;
  for (let i = 0; i < g.amounts.length && left > 0; i++) {
    const p = g.counts[i]! / g.n;
    const m = binomial(left, Math.min(1, p / rest), random);
    sum += m * g.amounts[i]!;
    left -= m;
    rest -= p;
  }
  return sum / g.n;
}

/**
 * Is the treatment's revenue per visitor different from the control's? Revenue is mostly zeros with a few large
 * values, far from normal on realistic samples, so the interval is a percentile bootstrap of the difference in
 * means rather than a t-interval. The p-value is the bootstrap's: twice the share of resampled differences on the
 * other side of 0 (approximate; the interval is what to read).
 */
export function compareRevenue(control: RevenueSample, treatment: RevenueSample, options: { iterations?: number; seed?: number; confidence?: number } = {}): Comparison | null {
  if (control.n === 0 || treatment.n === 0) return null;
  const { iterations = 2000, seed = 1, confidence = 0.95 } = options;
  const diff = mean(treatment) - mean(control);
  if (control.values.length + treatment.values.length === 0) return { diff: 0, ci: [0, 0], pValue: 1 };
  const random = rng(seed);
  const [c, t] = [group(control), group(treatment)];
  const diffs = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) diffs[i] = resampledMean(t, random) - resampledMean(c, random);
  diffs.sort();
  const tail = (1 - confidence) / 2;
  // As many resamples below the interval as above it (2000 at 95 %: 50 and 50).
  const lowerAt = Math.max(0, Math.floor(tail * iterations));
  const upperAt = Math.min(iterations - 1, Math.ceil((1 - tail) * iterations) - 1);
  const at = (i: number) => diffs[i]!;
  let below = 0;
  let above = 0;
  for (const d of diffs) {
    if (d <= 0) below++;
    if (d >= 0) above++;
  }
  return { diff, ci: [at(lowerAt), at(upperAt)], pValue: Math.min(1, (2 * Math.min(below, above)) / iterations) };
}

/**
 * Visitors per group to detect a relative lift `mde` in mean revenue per visitor (normal approximation, two-sided,
 * equal split), from the control's mean and variance so far. Infinity until the control has revenue.
 */
export function revenueSampleSize(control: RevenueSample, mde: number, alpha = 0.05, power = 0.8): number {
  const m = mean(control);
  if (m <= 0 || mde <= 0 || control.n < 2) return Infinity;
  const variance = control.values.reduce((a, v) => a + v * v, 0) / control.n - m * m;
  const z = normalQuantile(1 - alpha / 2) + normalQuantile(power);
  return Math.ceil((2 * z * z * variance) / (mde * m) ** 2);
}
