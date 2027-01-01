import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadCachedDiaperColors, refreshDiaperColors } from '@/data/diaperColors';
import { DIAPER_COLORS, LEGACY_DIAPER_COLORS } from '@/types/models';

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => { storage.set(key, value); },
  },
}));

const connection = { mode: 'server', serverUrl: 'https://baby.example.com/family/', token: 'token' } as const;

function advertise(colors: readonly string[]) {
  const choices = colors.map((value) => ({ value }));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ actions: { POST: { color: { choices } } } }),
  }));
}

afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

describe('remembered diaper colours', () => {
  it('keeps choices for the same server and subdirectory', async () => {
    advertise(DIAPER_COLORS);
    await expect(refreshDiaperColors(connection)).resolves.toEqual(DIAPER_COLORS);
    await expect(loadCachedDiaperColors('https://baby.example.com/family')).resolves.toEqual(DIAPER_COLORS);
    await expect(loadCachedDiaperColors('https://baby.example.com/another-family')).resolves.toBeNull();
  });

  it('keeps the previous answer through a failed probe, then accepts a newer answer', async () => {
    advertise(DIAPER_COLORS);
    await refreshDiaperColors(connection);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(refreshDiaperColors(connection)).resolves.toBeNull();
    await expect(loadCachedDiaperColors(connection.serverUrl)).resolves.toEqual(DIAPER_COLORS);

    advertise(LEGACY_DIAPER_COLORS);
    await expect(refreshDiaperColors(connection)).resolves.toEqual(LEGACY_DIAPER_COLORS);
    await expect(loadCachedDiaperColors(connection.serverUrl)).resolves.toEqual(LEGACY_DIAPER_COLORS);
  });
});
