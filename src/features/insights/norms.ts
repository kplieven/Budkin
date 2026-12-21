import type { TrendMetric } from './compute';

const DAY = 86400000;

export type NormKind = 'band' | 'floor' | 'ruleOfThumb' | 'none';
export interface NormBucket { maxAgeDays: number; lo: number; hi?: number }
export interface Norm {
  kind: NormKind;
  unit: string;
  buckets: NormBucket[];
  source: string;
  sourceUrl?: string;
  description?: string;
  disclaimer: string;
}

export const DISCLAIMER = 'General guidance, not medical advice. Every baby is different, so speak to your doctor or paediatrician.';

// Sources documented inline. Bands are population ranges, deliberately wide.
export const NORMS: Record<TrendMetric | 'wet' | 'dirty', Norm> = {
  // WHO 2019 guideline on sleep for children under 5 (total sleep incl. naps);
  // a global independent body stating the same age-banded ranges the US bodies use.
  totalSleep: { kind: 'band', unit: 'h', source: 'World Health Organization',
    sourceUrl: 'https://www.who.int/publications/i/item/9789241550536', disclaimer: DISCLAIMER,
    buckets: [{ maxAgeDays: 90, lo: 14, hi: 17 }, { maxAgeDays: 365, lo: 12, hi: 16 }, { maxAgeDays: 730, lo: 11, hi: 14 }] },
  // NHS: newborns feed "at least 8 to 12 times every 24 hours"; feeds become
  // fewer and longer with age (later buckets taper that guidance).
  feedsPerDay: { kind: 'band', unit: '/day', source: 'NHS',
    sourceUrl: 'https://www.nhs.uk/baby/breastfeeding-and-bottle-feeding/breastfeeding/the-first-few-days/', disclaimer: DISCLAIMER,
    buckets: [{ maxAgeDays: 30, lo: 8, hi: 12 }, { maxAgeDays: 90, lo: 7, hi: 9 }, { maxAgeDays: 180, lo: 5, hi: 7 }, { maxAgeDays: 365, lo: 4, hi: 6 }] },
  // NHS: "6 or more wet nappies a day" from ~day 5 onward; the first days ramp
  // up (lower floor for <=5 days). Floor line, no upper bound.
  wet: { kind: 'floor', unit: '/day', source: 'NHS',
    sourceUrl: 'https://www.nhs.uk/baby/breastfeeding-and-bottle-feeding/breastfeeding-problems/enough-milk/', disclaimer: DISCLAIMER,
    buckets: [{ maxAgeDays: 5, lo: 4 }, { maxAgeDays: 3650, lo: 6 }] },
  // Sleep-consultant rules of thumb: independent guidance, NOT medical consensus
  // (no European or WHO body defines named "wake windows").
  wakeWindow: { kind: 'ruleOfThumb', unit: 'min', source: 'Common sleep-consultant guidance',
    description: 'Daytime awake stretches between sleeps; overnight wakes between night sleeps are excluded.',
    disclaimer: DISCLAIMER,
    buckets: [{ maxAgeDays: 30, lo: 45, hi: 60 }, { maxAgeDays: 90, lo: 60, hi: 90 }, { maxAgeDays: 180, lo: 90, hi: 120 }, { maxAgeDays: 365, lo: 120, hi: 180 }] },
  longestStretch: { kind: 'ruleOfThumb', unit: 'h', source: 'Common sleep-consultant guidance', disclaimer: DISCLAIMER,
    buckets: [{ maxAgeDays: 30, lo: 2, hi: 4 }, { maxAgeDays: 90, lo: 4, hi: 6 }, { maxAgeDays: 180, lo: 6, hi: 9 }, { maxAgeDays: 365, lo: 8, hi: 11 }] },
  feedInterval: { kind: 'none', unit: 'h', source: '', disclaimer: DISCLAIMER, buckets: [] },
  dirty: { kind: 'none', unit: '/day', source: '', disclaimer: DISCLAIMER, buckets: [] },
};

function bucketFor(norm: Norm, ageDays: number): NormBucket | null {
  if (!norm.buckets.length) return null;
  for (const b of norm.buckets) if (ageDays <= b.maxAgeDays) return b;
  return norm.buckets[norm.buckets.length - 1];
}

/**
 * The highest age `NORMS.wakeWindow` has data for. `bucketFor` deliberately
 * falls back to the last bucket for any older age, which is right for drawing a
 * chart band but wrong for anything that ACTS on it: without this ceiling a
 * three-year-old's parent would be nudged toward a nap on 12-month guidance,
 * forever. Lives with the data, so an edit to the buckets keeps it in step.
 */
export const WAKE_WINDOW_MAX_AGE_DAYS = 365;

/** Null outside the range the source covers. `Number.isFinite` guards a NaN age from a
 *  corrupt `child.birth`: NaN fails both comparisons below, so without it we reach
 *  `bucketFor`, whose `NaN <= b.maxAgeDays` is always false and so returns the LAST
 *  bucket rather than null, scheduling a nap notification for a child of unknown age. */
export function wakeWindowBand(ageDays: number): NormBucket | null {
  if (!Number.isFinite(ageDays) || ageDays < 0 || ageDays > WAKE_WINDOW_MAX_AGE_DAYS) return null;
  return bucketFor(NORMS.wakeWindow, ageDays);
}

export type BandStatus = 'in' | 'below' | 'above';

/**
 * Where the baby's recent value sits relative to its age band, for the
 * at-a-glance "in typical range" chip. ONLY solid `band` norms qualify: floor
 * and rule-of-thumb norms are lower-confidence and stay unlabelled. Uses a short
 * rolling median so a single noisy day can't flip the chip, and the caller drops
 * the partial "today so far" window, so only complete windows are ever judged.
 */
export function bandStatus(norm: Norm, birthMs: number, points: { t: number; value: number }[]): BandStatus | null {
  if (norm.kind !== 'band' || points.length < 2) return null;
  const recent = points.slice(-3);
  const sorted = recent.map((p) => p.value).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const last = recent[recent.length - 1];
  const b = bucketFor(norm, (last.t - birthMs) / DAY);
  if (!b || b.hi == null) return null;
  if (med < b.lo) return 'below';
  if (med > b.hi) return 'above';
  return 'in';
}

export interface Band { lo: number[]; hi: number[] }

export function bandForRange(norm: Norm, birthMs: number, points: { t: number }[]): Band | null {
  if (norm.kind === 'none' || !points.length) return null;
  const lo: number[] = [], hi: number[] = [];
  for (const p of points) {
    const b = bucketFor(norm, (p.t - birthMs) / DAY);
    if (!b) return null;
    lo.push(b.lo);
    hi.push(b.hi ?? b.lo);
  }
  return { lo, hi };
}
