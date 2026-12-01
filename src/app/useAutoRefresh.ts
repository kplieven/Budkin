import { useEffect } from 'react';
import { AppState } from 'react-native';

import { shouldAutoRefresh } from '@/lib/autoRefresh';
import { useAppStore } from '@/store/useAppStore';

/**
 * Periodic server pull for screens left open (kiosk): AppState never leaves
 * 'active' there, so without this a change made on another device would not
 * appear until a manual refresh. Off unless enabled in Settings. Pull-only
 * (`push: false`): a poll must never write. The AppState gate doubles as the
 * web `document.visibilityState` check, which react-native-web mirrors, so a
 * hidden tab does not poll either.
 */
export function useAutoRefresh() {
  const enabled = useAppStore((s) => s.autoRefreshEnabled);
  const intervalSec = useAppStore((s) => s.autoRefreshIntervalSec);

  useEffect(() => {
    if (!enabled) return;
    let appState = AppState.currentState;
    const sub = AppState.addEventListener('change', (state) => {
      appState = state;
    });
    const id = setInterval(() => {
      const s = useAppStore.getState();
      if (!shouldAutoRefresh(s, appState)) return;
      void s.refresh({ push: false });
    }, Math.max(1, intervalSec) * 1000);
    return () => {
      sub.remove();
      clearInterval(id);
    };
  }, [enabled, intervalSec]);
}
