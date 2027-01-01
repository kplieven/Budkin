import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Chip } from '@/components/Chip';
import { loadCachedDiaperColors, refreshDiaperColors } from '@/data/diaperColors';
import type { Connection } from '@/data/repository';
import { useAppStore } from '@/store/useAppStore';
import { SOLID_COLORS } from '@/theme/tokens';
import { DIAPER_COLORS, LEGACY_DIAPER_COLORS, type DiaperColor } from '@/types/models';

export function DiaperColorPicker({ value, onChange, tint }: {
  value?: DiaperColor;
  onChange: (value: DiaperColor) => void;
  tint: string;
}) {
  const connection = useAppStore((s) => s.connection);
  const offline = useAppStore((s) => s.offline);
  const [discovered, setDiscovered] = useState<{ connection: Connection; colors: DiaperColor[] }>();

  useEffect(() => {
    if (connection?.mode !== 'server') return;
    let active = true;
    async function load(conn: Extract<Connection, { mode: 'server' }>) {
      const cached = await loadCachedDiaperColors(conn.serverUrl);
      if (!active) return;
      if (cached !== null) setDiscovered({ connection: conn, colors: cached });
      if (offline) return;
      const fresh = await refreshDiaperColors(conn);
      if (active && fresh !== null) setDiscovered({ connection: conn, colors: fresh });
    }
    void load(connection);
    return () => { active = false; };
  }, [connection, offline]);

  const serverColors: readonly DiaperColor[] = discovered?.connection === connection
    ? discovered.colors
    : LEGACY_DIAPER_COLORS;
  // Keep the existing colour visible while editing a synced entry with no metadata.
  const choices = connection?.mode === 'server'
    ? DIAPER_COLORS.filter((color) => color === value || serverColors.includes(color))
    : DIAPER_COLORS;

  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
      {choices.map((color) => (
        <Chip
          key={color}
          label={color.charAt(0).toUpperCase() + color.slice(1)}
          color={tint}
          swatch={SOLID_COLORS[color]}
          selected={value === color}
          onPress={() => onChange(color)}
        />
      ))}
    </View>
  );
}
