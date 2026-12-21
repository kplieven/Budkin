import { describe, expect, it } from 'vitest';

import {
  AUTO_REFRESH_INTERVAL_DEFAULT_SEC,
  AUTO_REFRESH_INTERVAL_MAX_SEC,
  AUTO_REFRESH_INTERVAL_MIN_SEC,
  clampAutoRefreshIntervalSec,
  shouldAutoRefresh,
} from '@/lib/autoRefresh';

describe('clampAutoRefreshIntervalSec', () => {
  it('keeps an in-range value, rounded to whole seconds', () => {
    expect(clampAutoRefreshIntervalSec(45)).toBe(45);
    expect(clampAutoRefreshIntervalSec(45.6)).toBe(46);
  });

  it('clamps to the bounds', () => {
    expect(clampAutoRefreshIntervalSec(1)).toBe(AUTO_REFRESH_INTERVAL_MIN_SEC);
    expect(clampAutoRefreshIntervalSec(999999)).toBe(AUTO_REFRESH_INTERVAL_MAX_SEC);
    expect(clampAutoRefreshIntervalSec(-30)).toBe(AUTO_REFRESH_INTERVAL_MIN_SEC);
  });

  it('falls back to the default on NaN and infinities rather than clamping to an edge', () => {
    expect(clampAutoRefreshIntervalSec(NaN)).toBe(AUTO_REFRESH_INTERVAL_DEFAULT_SEC);
    expect(clampAutoRefreshIntervalSec(Infinity)).toBe(AUTO_REFRESH_INTERVAL_DEFAULT_SEC);
    expect(clampAutoRefreshIntervalSec(NaN, 30)).toBe(30);
  });
});

describe('shouldAutoRefresh', () => {
  const server = { connection: { mode: 'server' }, simulateOffline: false };

  it('fires when active on a server connection', () => {
    expect(shouldAutoRefresh(server, 'active')).toBe(true);
  });

  it('does not fire in the background or a hidden tab', () => {
    expect(shouldAutoRefresh(server, 'background')).toBe(false);
    expect(shouldAutoRefresh(server, 'inactive')).toBe(false);
  });

  it('does not fire in local mode or without a connection', () => {
    expect(shouldAutoRefresh({ connection: { mode: 'local' }, simulateOffline: false }, 'active')).toBe(false);
    expect(shouldAutoRefresh({ connection: null, simulateOffline: false }, 'active')).toBe(false);
  });

  it('does not fire while offline simulation is on', () => {
    expect(shouldAutoRefresh({ connection: { mode: 'server' }, simulateOffline: true }, 'active')).toBe(false);
  });
});
