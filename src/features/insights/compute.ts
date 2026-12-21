import type { Entry, Timer } from '@/types/models';

export const DAY = 86400000;

/** Local midnight (ms) of the calendar day containing `ms`. */
export function dayStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Start (ms) of the local-day window anchored at `originHour` that contains `ms`. 12 is the
 * classic noon-to-noon window, where a normal night lands as one contiguous block in the
 * middle; 0 gives calendar days. The tab's single day boundary, so the heatmap and the
 * per-window trend bucketing agree.
 */
export function windowStart(ms: number, originHour: number): number {
  const d = new Date(ms);
  const origin = new Date(d.getFullYear(), d.getMonth(), d.getDate(), originHour).getTime();
  return ms >= origin ? origin : new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, originHour).getTime();
}

export function nextWindowStart(winStart: number, originHour = new Date(winStart).getHours()): number {
  const d = new Date(winStart);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, originHour).getTime();
}

export function noonWindowStart(ms: number): number {
  return windowStart(ms, 12);
}

export type TrendMetric = 'totalSleep' | 'longestStretch' | 'wakeWindow' | 'feedsPerDay' | 'feedInterval';
export interface TrendPoint { t: number; value: number }

export interface HeatSegment { x0: number; x1: number; nap: boolean }
/** A drawable interval in [0,1) origin coordinates. */
export interface HeatBar { x0: number; x1: number }
export interface HeatRow {
  offsetFromToday: number;
  segments: HeatSegment[];
  /** completed feeding intervals, drawn over sleep so feeding wins any overlap */
  feeds: HeatBar[];
  /** diaper event x-positions in [0,1), drawn as full-height vertical bars */
  diapers: number[];
}

/**
 * One row per window, newest last, x in [0,1) from the origin hour, so a night is a
 * single contiguous block centred in the row. Rows span the oldest in-range data window
 * through today inclusive: interior gap days render as empty rows, nothing older than the
 * data is padded, and [] comes back when no sleep falls in range. Sleeps crossing the
 * origin spill into two rows.
 */
export function buildSleepHeatmap(entries: Entry[], now: number, days = 28, originHour = 12): HeatRow[] {
  const todayWin = windowStart(now, originHour);
  const rows = new Map<number, HeatSegment[]>();
  let oldest = -1;
  for (const e of entries) {
    if (e.type !== 'sleep' || e.end == null) continue;
    let start = e.start;
    const end = e.end;
    while (start < end) {
      const win = windowStart(start, originHour);
      const winEnd = nextWindowStart(win, originHour);
      const segEnd = Math.min(end, winEnd);
      const offset = Math.round((todayWin - win) / DAY);
      if (offset >= 0 && offset < days) {
        const x0 = (start - win) / (winEnd - win);
        const x1 = (segEnd - win) / (winEnd - win);
        if (x1 - x0 > 0.001) {
          const arr = rows.get(offset) ?? [];
          arr.push({ x0, x1, nap: e.nap });
          rows.set(offset, arr);
          if (offset > oldest) oldest = offset;
        }
      }
      start = segEnd;
    }
  }
  if (oldest < 0) return [];

  // Only rows that already exist get markers, so the heatmap stays sleep-anchored.
  const feedsByOffset = new Map<number, HeatBar[]>();
  const diapersByOffset = new Map<number, number[]>();
  for (const e of entries) {
    if (e.type === 'feeding') {
      if (e.end == null) continue;
      let start = e.start;
      const end = e.end;
      while (start < end) {
        const win = windowStart(start, originHour);
        const winEnd = nextWindowStart(win, originHour);
        const segEnd = Math.min(end, winEnd);
        const offset = Math.round((todayWin - win) / DAY);
        if (offset >= 0 && offset <= oldest) {
          const x0 = (start - win) / (winEnd - win);
          const x1 = (segEnd - win) / (winEnd - win);
          if (x1 - x0 > 0.001) (feedsByOffset.get(offset) ?? feedsByOffset.set(offset, []).get(offset)!).push({ x0, x1 });
        }
        start = segEnd;
      }
    } else if (e.type === 'diaper') {
      const win = windowStart(e.time, originHour);
      const offset = Math.round((todayWin - win) / DAY);
      if (offset < 0 || offset > oldest) continue;
      (diapersByOffset.get(offset) ?? diapersByOffset.set(offset, []).get(offset)!).push(
        (e.time - win) / (nextWindowStart(win, originHour) - win),
      );
    }
  }

  const out: HeatRow[] = [];
  for (let offset = oldest; offset >= 0; offset--) {
    out.push({
      offsetFromToday: offset,
      segments: rows.get(offset) ?? [],
      feeds: feedsByOffset.get(offset) ?? [],
      diapers: diapersByOffset.get(offset) ?? [],
    });
  }
  return out;
}

/**
 * A sleep straddling either boundary contributes only its overlapping part. In-progress
 * sleeps are ignored.
 */
export function sleepMsInWindow(entries: Entry[], winStart: number): number {
  const winEnd = nextWindowStart(winStart);
  let ms = 0;
  for (const e of entries) {
    if (e.type !== 'sleep' || e.end == null) continue;
    ms += Math.max(0, Math.min(e.end, winEnd) - Math.max(e.start, winStart));
  }
  return ms;
}

/**
 * `sleepMsInWindow` plus the elapsed part of any running sleep timer, the "sleep so far
 * today" number Home shows. Pass `now` from the store's ticking clock and it counts live.
 *
 * Counts by `saveAs`, not `activity`: `saveAs` is what the timer will be written as when
 * stopped, so a quick timer switched to sleep belongs in this total. A `now` before the
 * start contributes 0, never a negative.
 *
 * Timers are NOT scoped to a child here: pass `timersForChild(...)` output, as `entries`
 * must already be `entriesForChild(...)` output. Two overlapping running timers
 * double-count, deliberately, because `sleepMsInWindow` does not deduplicate overlapping
 * completed sleeps either, so the number is the same before and after they stop.
 */
export function liveSleepMsInWindow(entries: Entry[], timers: Timer[], winStart: number, now: number): number {
  const winEnd = nextWindowStart(winStart);
  let ms = sleepMsInWindow(entries, winStart);
  for (const tm of timers) {
    if (tm.saveAs !== 'sleep') continue;
    ms += Math.max(0, Math.min(now, winEnd) - Math.max(tm.start, winStart));
  }
  return ms;
}

export interface DiaperDay { t: number; wet: number; dirty: number }

export function buildDiaperSeries(entries: Entry[], now: number, rangeDays: number, originHour = 12): DiaperDay[] {
  const cutoff = now - rangeDays * DAY;
  const byDay = new Map<number, { wet: number; dirty: number }>();
  for (const e of entries) {
    if (e.type !== 'diaper' || e.time < cutoff) continue;
    const d = windowStart(e.time, originHour);
    const cur = byDay.get(d) ?? { wet: 0, dirty: 0 };
    if (e.wet) cur.wet += 1;   // independent signals: a both-diaper increments
    if (e.solid) cur.dirty += 1; // each of them, never their sum
    byDay.set(d, cur);
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, wet: v.wet, dirty: v.dirty }));
}

const HOUR = 3600000;

export function buildTrend(entries: Entry[], metric: TrendMetric, now: number, rangeDays: number, originHour = 12): TrendPoint[] {
  const cutoff = now - rangeDays * DAY;

  if (metric === 'feedsPerDay' || metric === 'feedInterval') {
    const byDay = new Map<number, number[]>();
    for (const e of entries) {
      if (e.type !== 'feeding' || e.start < cutoff) continue;
      const d = windowStart(e.start, originHour);
      (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(e.start);
    }
    const out: TrendPoint[] = [];
    for (const [d, starts] of [...byDay.entries()].sort((a, b) => a[0] - b[0])) {
      if (metric === 'feedsPerDay') { out.push({ t: d, value: starts.length }); continue; }
      if (starts.length < 2) continue;
      starts.sort((a, b) => a - b);
      let sum = 0;
      for (let i = 1; i < starts.length; i++) sum += starts[i] - starts[i - 1];
      out.push({ t: d, value: sum / (starts.length - 1) / HOUR });
    }
    return out;
  }

  if (metric === 'totalSleep') {
    // Split each sleep at the window boundaries so the part before counts to the previous
    // window and the part after to the next. The same seam the heatmap draws, so the
    // graph and this number agree on a straddler.
    const msByWin = new Map<number, number>();
    for (const e of entries) {
      if (e.type !== 'sleep' || e.end == null || e.end < cutoff) continue;
      let start = e.start;
      const end = e.end;
      while (start < end) {
        const win = windowStart(start, originHour);
        const segEnd = Math.min(end, nextWindowStart(win, originHour));
        msByWin.set(win, (msByWin.get(win) ?? 0) + (segEnd - start));
        start = segEnd;
      }
    }
    return [...msByWin.entries()].sort((a, b) => a[0] - b[0]).map(([t, ms]) => ({ t, value: ms / HOUR }));
  }

  if (metric === 'wakeWindow') {
    // Pair consecutive completed sleeps globally before bucketing so awake stretches
    // crossing originHour are preserved, and look back 6h before cutoff so the first
    // window in range doesn't drop a gap whose preceding sleep ended just before cutoff.
    const sleeps: { start: number; end: number; nap: boolean }[] = [];
    for (const e of entries) {
      if (e.type !== 'sleep' || e.end == null || e.end <= e.start || e.end < cutoff - 6 * HOUR) continue;
      sleeps.push({ start: e.start, end: e.end, nap: e.nap });
    }
    if (sleeps.length < 2) return [];
    // Sort by start ascending; on equal start put the longer enclosing sleep first so a
    // shorter nested sleep doesn't steal its gap or override its nap flag.
    sleeps.sort((a, b) => a.start - b.start || b.end - a.end || Number(b.nap) - Number(a.nap));

    const gapsByWin = new Map<number, number[]>();
    let prev = sleeps[0];
    for (let i = 1; i < sleeps.length; i++) {
      const curr = sleeps[i];
      const gap = curr.start - prev.end;
      if (gap > 0 && gap < 6 * HOUR && (prev.nap || curr.nap) && curr.start >= cutoff) {
        const w = windowStart(curr.start, originHour);
        (gapsByWin.get(w) ?? gapsByWin.set(w, []).get(w)!).push(gap);
      }
      if (curr.end > prev.end) prev = curr;
    }
    return [...gapsByWin.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([t, gaps]) => ({ t, value: gaps.reduce((s, g) => s + g, 0) / gaps.length / 60000 }));
  }

  // Bucketed by the window a sleep STARTS in: a continuous stretch is a single thing,
  // not a duration to apportion.
  const maxByWin = new Map<number, number>();
  for (const e of entries) {
    if (e.type !== 'sleep' || e.end == null || e.end < cutoff) continue;
    const w = windowStart(e.start, originHour);
    const dur = e.end - e.start;
    const cur = maxByWin.get(w);
    if (cur == null || dur > cur) maxByWin.set(w, dur);
  }
  return [...maxByWin.entries()].sort((a, b) => a[0] - b[0]).map(([t, ms]) => ({ t, value: ms / HOUR }));
}
