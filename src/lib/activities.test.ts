import { describe, expect, it } from 'vitest';

import {
  ALL_ACTIVITIES,
  DIAPER_LEVELS,
  INTAKE_LEVELS,
  allowsMultipleChildren,
  feedAmountKind,
  intakeLevelLabel,
  sanitizeHiddenActivities,
  visibleActivities,
  visibleStatusActivities,
  type LevelSet,
} from '@/lib/activities';
import type { ActivityType } from '@/types/models';

describe('feedAmountKind partitions feeding amounts into level, volume, and solid', () => {
  it('is solid whenever feedType is solid, regardless of method', () => {
    for (const m of ['parent', 'self', 'bottle', 'left', undefined] as const) {
      expect(feedAmountKind('solid', m)).toBe('solid');
    }
  });

  it('is volume for liquid bottle/formula/fortified feeds and undefined fallback', () => {
    expect(feedAmountKind('formula', 'bottle')).toBe('volume');
    expect(feedAmountKind('fortified', 'bottle')).toBe('volume');
    expect(feedAmountKind('breast', 'bottle')).toBe('volume'); // expressed milk
    expect(feedAmountKind(undefined, undefined)).toBe('volume');
    expect(feedAmountKind(undefined, 'left')).toBe('volume');
  });

  it('is level for a breast feed not given by bottle', () => {
    for (const m of ['left', 'right', 'both', 'parent', 'self', undefined] as const) {
      expect(feedAmountKind('breast', m)).toBe('level');
    }
  });
});

describe('allowsMultipleChildren gates the "log for both" affordance', () => {
  it('allows the routines siblings genuinely share', () => {
    for (const type of ['feeding', 'sleep', 'diaper', 'bath', 'tummy'] as const) {
      expect(allowsMultipleChildren(type)).toBe(true);
    }
  });

  it('refuses pumping, so duplicating a session cannot double-count the milk', () => {
    // Pumping is parent-side: one session produces one volume, and copying it onto
    // each child inflates every aggregate built on it.
    expect(allowsMultipleChildren('pumping')).toBe(false);
  });

  it('refuses measurements and one-off records', () => {
    for (const type of ['temperature', 'medication', 'note', 'milestone'] as const) {
      expect(allowsMultipleChildren(type)).toBe(false);
    }
  });

  it('is an allow-list, so a newly added activity is never silently included', () => {
    const known: ActivityType[] = [...ALL_ACTIVITIES, 'note', 'milestone'];
    expect(known.filter(allowsMultipleChildren)).toEqual(['feeding', 'sleep', 'diaper', 'tummy', 'bath']);
  });
});

describe('three-level scales', () => {
  const sets: [string, LevelSet][] = [
    ['diaper', DIAPER_LEVELS],
    ['intake', INTAKE_LEVELS],
  ];

  for (const [name, set] of sets) {
    it(`${name} has three labels`, () => {
      expect(set.labels).toHaveLength(3);
    });

    // The invariant every bucket has to hold: what the scale writes, it reads back.
    // Without it a level saved today would light up a different button tomorrow.
    it(`${name} buckets its own levels to themselves`, () => {
      expect([1, 2, 3].map(set.bucket)).toEqual([1, 2, 3]);
    });

    it(`${name} lands any finite number on a real level`, () => {
      for (const v of [-99, 0, 0.5, 1.5, 2.5, 4, 7, 10, 1e6]) expect([1, 2, 3]).toContain(set.bucket(v));
    });
  }

  it('diaper keeps its original wording and bucketing', () => {
    expect(DIAPER_LEVELS.labels).toEqual(['Small', 'Medium', 'Large']);
    expect([0, 1].map(DIAPER_LEVELS.bucket)).toEqual([1, 1]);
    expect(DIAPER_LEVELS.bucket(2)).toBe(2);
    expect([3, 4, 10].map(DIAPER_LEVELS.bucket)).toEqual([3, 3, 3]);
  });

  it('intake words the levels', () => {
    expect(INTAKE_LEVELS.labels).toEqual(['A little', 'Some', 'A lot']);
    expect([1, 2, 3].map(intakeLevelLabel)).toEqual(['A little', 'Some', 'A lot']);
  });

  it('intake reads a legacy score above 3 by thirds, since it cannot be a level', () => {
    // Nothing writes above 3, so 4 and up can only be an old 1-to-10 score and gets
    // the same reading the wire format gives one.
    for (const score of [4, 5, 6, 7]) expect(intakeLevelLabel(score)).toBe('Some');
    for (const score of [8, 9, 10]) expect(intakeLevelLabel(score)).toBe('A lot');
  });

  it('intake is deliberately non-monotonic across the 3/4 boundary', () => {
    // The seam between the two ranges, pinned so it cannot be "tidied" into a
    // monotonic bucket: that would either mangle today's levels or misread every old
    // score. 3 is the top LEVEL, 4 is a mid old SCORE.
    expect(intakeLevelLabel(3)).toBe('A lot');
    expect(intakeLevelLabel(4)).toBe('Some');
    expect(INTAKE_LEVELS.bucket(3)).toBe(3);
    expect(INTAKE_LEVELS.bucket(4)).toBe(2);
  });

  it('intake keeps the residual ambiguity to old scores of 2 and 3', () => {
    // A stored 2 or 3 is both a valid level and a valid old score, so it reads as
    // today's level. Every other old score reads the same either way, which is what
    // keeps the two directions of sync agreeing.
    const byThirds = (v: number) => (v <= 3 ? 1 : v <= 7 ? 2 : 3);
    const disagrees = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((v) => INTAKE_LEVELS.bucket(v) !== byThirds(v));
    expect(disagrees).toEqual([2, 3]);
  });
});

describe('Home tile visibility', () => {
  it('visibleActivities drops the hidden ones and keeps Home order', () => {
    expect(visibleActivities(['pumping', 'feeding'])).toEqual(['sleep', 'diaper', 'tummy', 'bath', 'temperature', 'medication']);
    expect(visibleActivities([])).toEqual(ALL_ACTIVITIES);
  });

  it('visibleStatusActivities mirrors the Home-tile visibility for the stat strip', () => {
    expect(visibleStatusActivities([])).toEqual(['feeding', 'sleep', 'diaper']);
    expect(visibleStatusActivities(['sleep'])).toEqual(['feeding', 'diaper']);
    expect(visibleStatusActivities(['feeding', 'sleep', 'diaper'])).toEqual([]);
    // activities without a stat tile are ignored by the strip
    expect(visibleStatusActivities(['bath', 'pumping'])).toEqual(['feeding', 'sleep', 'diaper']);
  });

  it('sanitizeHiddenActivities keeps known tiles once each, in Home order', () => {
    expect(sanitizeHiddenActivities(['bath', 'pumping', 'bath'])).toEqual(['pumping', 'bath']);
  });

  it('sanitizeHiddenActivities drops what is not a Home tile', () => {
    // `note` and `milestone` are real ActivityTypes but never tiles.
    expect(sanitizeHiddenActivities(['note', 'milestone', 'bogus', 42, 'tummy'])).toEqual(['tummy']);
  });

  it('sanitizeHiddenActivities never hides every tile', () => {
    expect(sanitizeHiddenActivities([...ALL_ACTIVITIES])).toEqual([]);
  });

  it('sanitizeHiddenActivities reads anything but an array as nothing hidden', () => {
    for (const raw of [undefined, null, 'pumping', { pumping: true }]) expect(sanitizeHiddenActivities(raw)).toEqual([]);
  });
});
