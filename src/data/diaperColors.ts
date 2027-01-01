import AsyncStorage from '@react-native-async-storage/async-storage';

import { BabybuddyClient, normalizeServerUrl } from '@/api/client';
import type { Connection } from '@/data/repository';
import { DIAPER_COLORS, type DiaperColor } from '@/types/models';

const cacheKey = (serverUrl: string) => `budkin.diaperColors.v1:${normalizeServerUrl(serverUrl)}`;

export async function loadCachedDiaperColors(serverUrl: string): Promise<DiaperColor[] | null> {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(serverUrl));
    const saved: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(saved) ? DIAPER_COLORS.filter((color) => saved.includes(color)) : null;
  } catch {
    return null;
  }
}

export async function refreshDiaperColors(conn: Extract<Connection, { mode: 'server' }>): Promise<DiaperColor[] | null> {
  const client = new BabybuddyClient(conn.serverUrl, conn.token);
  const colors = await client.getDiaperColors().catch(() => null);
  // A proxy can answer OPTIONS itself or block it. Keep the last known choices.
  if (colors !== null) {
    await AsyncStorage.setItem(cacheKey(conn.serverUrl), JSON.stringify(colors)).catch(() => {});
  }
  return colors;
}
