/**
 * Deterministic assignment to experiment variants (ADR-005): the same visitor always gets the same variant of the same
 * experiment, with no database lookup, and the same answer on every server. Different experiments are independent
 * because the experiment key is part of the hash.
 */

/** FNV-1a, 32 bit. Not cryptographic; it only has to spread similar inputs evenly. */
export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // FNV alone mixes the last characters poorly; a final avalanche step (from murmur3) fixes that.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export interface WeightedVariant {
  weight: number;
}

/** Bucket 0–9999 for this visitor in this experiment. */
export const bucket = (visitorKey: string, experimentKey: string) => hash32(`${visitorKey}:${experimentKey}`) % 10_000;

/** Index of the variant whose cumulative weight range (weights sum to 100) contains the bucket. */
export function pickByWeight(bucketValue: number, variants: readonly WeightedVariant[]): number {
  const total = variants.reduce((sum, v) => sum + v.weight, 0);
  let edge = 0;
  for (let i = 0; i < variants.length; i++) {
    edge += (variants[i]!.weight / total) * 10_000;
    if (bucketValue < edge) return i;
  }
  return variants.length - 1;
}
