/** Pure half of the auto-refresh polling: the interval bounds/clamp and the gate
 *  that decides whether a tick should fire a pull. The timer itself lives in
 *  src/app/useAutoRefresh.ts. */

export const AUTO_REFRESH_INTERVAL_MIN_SEC = 10;
export const AUTO_REFRESH_INTERVAL_MAX_SEC = 3600;
export const AUTO_REFRESH_INTERVAL_DEFAULT_SEC = 60;

/** Whole seconds clamped into [MIN, MAX]; a non-finite input falls back rather than
 *  clamping to an edge, so a corrupt stored value resets to the default. */
export function clampAutoRefreshIntervalSec(n: number, fallback = AUTO_REFRESH_INTERVAL_DEFAULT_SEC): number {
  if (!Number.isFinite(n)) return fallback;
  return Math.min(AUTO_REFRESH_INTERVAL_MAX_SEC, Math.max(AUTO_REFRESH_INTERVAL_MIN_SEC, Math.round(n)));
}

/** Structural on purpose: the store satisfies it without this module importing the
 *  store back. */
export interface AutoRefreshGate {
  connection: { mode: string } | null;
  simulateOffline: boolean;
}

/** Whether a polling tick should pull right now. Backgrounded or hidden apps are
 *  skipped because returning to the foreground already fires `refresh()` via
 *  AppState; local mode and the offline simulation never poll, and `refresh()` is
 *  itself a no-op for both. */
export function shouldAutoRefresh(s: AutoRefreshGate, appState: string): boolean {
  if (appState !== 'active') return false;
  if (s.connection == null || s.connection.mode !== 'server' || s.simulateOffline) return false;
  return true;
}
