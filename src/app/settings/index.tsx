import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Chip } from '@/components/Chip';
import { isHovered } from '@/components/hover';
import { Icon } from '@/components/Icon';
import { IconButton } from '@/components/IconButton';
import { Tappable } from '@/components/press';
import { Toggle } from '@/components/Toggle';
import { Txt } from '@/components/Txt';
import { ConfirmDisconnectSheet } from '@/features/connect/ConfirmDisconnectSheet';
import { entryCountLabel } from '@/features/queue/queueView';
import { treatmentDosageLabel, treatmentScheduleLabel } from '@/features/treatments/treatmentLabels';
import { ALL_ACTIVITIES, visibleActivities } from '@/lib/activities';
import { versionLabel } from '@/lib/appVersion';
import { AUTO_REFRESH_INTERVAL_MAX_SEC, AUTO_REFRESH_INTERVAL_MIN_SEC } from '@/lib/autoRefresh';
import { backOr } from '@/lib/nav';
import { DesktopPage } from '@/shell/DesktopPage';
import { useDesktopShell } from '@/shell/useDesktopShell';
import {
  BATH_INTERVAL_MAX,
  BATH_INTERVAL_MIN,
  fmtDayStartHour,
  fmtMinuteOfDay,
  parseMinuteOfDay,
  rhythmForChild,
  selectServerMode,
} from '@/store/selectors';
import { useAppStore } from '@/store/useAppStore';
import { fontFamily } from '@/theme/fonts';
import { makeSettingsListStyles } from '@/theme/settingsList';
import { useTheme } from '@/theme/useTheme';

/**
 * One endpoint of the nap window as a type-able 24-hour clock field, the same
 * digits-first shorthand as the log sheet's time editor ("7" is 07:00, "730" is
 * 07:30).
 *
 * Draft-then-commit, not commit-per-keystroke: the field holds its own text while
 * focused and only writes on blur or submit. Unparseable text is discarded
 * silently and the stored value comes back, so a half-typed "1" can never land
 * as 01:00.
 */
function ClockField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (min: number) => void;
}) {
  const t = useTheme();
  const [text, setText] = useState<string | null>(null); // null = not editing

  const display = fmtMinuteOfDay(value);

  const commit = (raw: string) => {
    setText(null);
    const min = parseMinuteOfDay(raw);
    if (min != null) onCommit(min);
  };

  // The sizing View around the TextInput is load-bearing on react-native-web: a
  // TextInput left as a direct flex item keeps min-width: auto and overflows the row.
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Txt weight={600} size={11.5} color={t.faint} tracking={0.2}>
        {label}
      </Txt>
      <TextInput
        value={text ?? display}
        onFocus={() => setText('')}
        onChangeText={setText}
        onBlur={() => text != null && commit(text)}
        onSubmitEditing={() => text != null && commit(text)}
        placeholder={display}
        placeholderTextColor={t.faint}
        inputMode="numeric"
        keyboardType="number-pad"
        returnKeyType="done"
        selectTextOnFocus
        accessibilityLabel={label}
        style={{
          width: '100%',
          height: 46,
          borderRadius: 12,
          backgroundColor: t.surface,
          borderWidth: 1.5,
          borderColor: text != null ? t.primary : t.line2,
          textAlign: 'center',
          fontSize: 19,
          fontFamily: fontFamily(800),
          fontVariant: ['tabular-nums'],
          color: t.text,
        }}
      />
    </View>
  );
}

/**
 * A whole-number setting as a type-able field with − / + on either side.
 *
 * Same draft-then-commit as ClockField, and here it is load-bearing rather than
 * tidy: the store's clamp turns NaN into the DEFAULT, not into the previous value,
 * so committing per keystroke would reset a user's 5 to 3 and persist it the moment
 * they cleared the field to type a new number.
 */
function CountField({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (n: number) => void;
}) {
  const t = useTheme();
  const [text, setText] = useState<string | null>(null); // null = not editing

  const display = String(value);
  const atMin = value <= min;
  const atMax = value >= max;

  const commit = (raw: string) => {
    setText(null);
    const n = Number(raw.trim());
    // Number('') is 0, which would clamp to the minimum rather than cancel, so
    // an emptied field has to be caught before the parse is trusted.
    if (!raw.trim() || !Number.isFinite(n)) return;
    onCommit(Math.min(max, Math.max(min, Math.round(n))));
  };

  // Stepping abandons any half-typed draft and moves from the stored value, so the
  // two ways of editing can never compose into something out of range.
  const step = (delta: -1 | 1) => {
    setText(null);
    const next = Math.min(max, Math.max(min, value + delta));
    if (next !== value) onCommit(next);
  };

  const btn = (disabled: boolean) => ({
    width: 54,
    height: 46,
    borderRadius: 12,
    backgroundColor: t.chip,
    borderWidth: 1.5,
    borderColor: t.line,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    opacity: disabled ? 0.4 : 1,
    cursor: (disabled ? 'auto' : 'pointer') as 'auto' | 'pointer',
  });

  return (
    <View style={{ gap: 4 }}>
      <Txt weight={600} size={11.5} color={t.faint} tracking={0.2}>
        {label}
      </Txt>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Tappable
          onPress={() => step(-1)}
          disabled={atMin}
          accessibilityRole="button"
          accessibilityLabel={`Fewer ${label.toLowerCase()}`}
          accessibilityState={{ disabled: atMin }}
          style={(s) => [btn(atMin), !atMin && isHovered(s) && { backgroundColor: t.elevated }]}
        >
          <Txt unselectable weight={700} size={22} color={t.text}>
            −
          </Txt>
        </Tappable>
        {/* Sizing View for the same react-native-web reason as in ClockField. */}
        <View style={{ flex: 1, minWidth: 0 }}>
          <TextInput
            value={text ?? display}
            onFocus={() => setText('')}
            onChangeText={setText}
            onBlur={() => text != null && commit(text)}
            onSubmitEditing={() => text != null && commit(text)}
            placeholder={display}
            placeholderTextColor={t.faint}
            inputMode="numeric"
            keyboardType="number-pad"
            returnKeyType="done"
            selectTextOnFocus
            accessibilityLabel={label}
            style={{
              width: '100%',
              height: 46,
              borderRadius: 12,
              backgroundColor: t.surface,
              borderWidth: 1.5,
              borderColor: text != null ? t.primary : t.line2,
              textAlign: 'center',
              fontSize: 19,
              fontFamily: fontFamily(800),
              fontVariant: ['tabular-nums'],
              color: t.text,
            }}
          />
        </View>
        <Tappable
          onPress={() => step(1)}
          disabled={atMax}
          accessibilityRole="button"
          accessibilityLabel={`More ${label.toLowerCase()}`}
          accessibilityState={{ disabled: atMax }}
          style={(s) => [btn(atMax), !atMax && isHovered(s) && { backgroundColor: t.elevated }]}
        >
          <Txt unselectable weight={700} size={22} color={t.text}>
            +
          </Txt>
        </Tappable>
      </View>
    </View>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** 0 is the OFF switch for a rhythm axis, not a degenerate "every 0 days". */
function bathCadencePhrase(days: number): string {
  if (days === 0) return 'off';
  return days === 1 ? 'every day' : `every ${days} days`;
}

export default function Settings() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const desktop = useDesktopShell();
  const themeMode = useAppStore((s) => s.themeMode);
  const unitSystem = useAppStore((s) => s.unitSystem);
  const simulateOffline = useAppStore((s) => s.simulateOffline);
  const networkOnline = useAppStore((s) => s.networkOnline);
  const connection = useAppStore((s) => s.connection);
  const queueCount = useAppStore((s) => s.queueCount);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const setUnitSystem = useAppStore((s) => s.setUnitSystem);
  const hiddenActivities = useAppStore((s) => s.hiddenActivities);
  const children = useAppStore((s) => s.children);
  const bathRhythms = useAppStore((s) => s.bathRhythms);
  const legacyRhythm = useAppStore((s) => s.legacyRhythm);
  const setBathRhythm = useAppStore((s) => s.setBathRhythm);
  const napWindowStartMin = useAppStore((s) => s.napWindowStartMin);
  const napWindowEndMin = useAppStore((s) => s.napWindowEndMin);
  const setNapWindow = useAppStore((s) => s.setNapWindow);
  const rhythmOriginHour = useAppStore((s) => s.rhythmOriginHour);
  const setRhythmOriginHour = useAppStore((s) => s.setRhythmOriginHour);
  const toggleOffline = useAppStore((s) => s.toggleOffline);
  const autoRefreshEnabled = useAppStore((s) => s.autoRefreshEnabled);
  const autoRefreshIntervalSec = useAppStore((s) => s.autoRefreshIntervalSec);
  const setAutoRefreshEnabled = useAppStore((s) => s.setAutoRefreshEnabled);
  const setAutoRefreshInterval = useAppStore((s) => s.setAutoRefreshInterval);
  const disconnect = useAppStore((s) => s.disconnect);
  const profile = useAppStore((s) => s.profile);
  const loadProfile = useAppStore((s) => s.loadProfile);
  const openAdopt = useAppStore((s) => s.openAdopt);
  const entries = useAppStore((s) => s.entries);
  const treatments = useAppStore((s) => s.treatments);
  const selectedChildId = useAppStore((s) => s.selectedChildId);
  const openTreatmentEditor = useAppStore((s) => s.openTreatmentEditor);
  const openSwitcherAt = useAppStore((s) => s.openSwitcherAt);

  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  // Always lands on General: per-baby settings are one tap away via the pill, but
  // there's no single "current baby" that's right to jump to when Settings opens.
  const [activeTab, setActiveTab] = useState<'general' | 'baby'>('general');

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const { group, row, sectionLabel } = makeSettingsListStyles(t);

  const host =
    connection?.mode === 'local'
      ? 'Local mode'
      : connection?.mode === 'server'
        ? connection.serverUrl.replace(/^https?:\/\//, '') || '—'
        : '—';
  const tokenMask =
    connection?.mode === 'local'
      ? 'No server'
      : connection?.mode === 'server' && connection.token
        ? `Connected · token ••••${connection.token.slice(-4)}`
        : 'Not connected';

  // Read-only, from /api/profile/. Shown ONLY when the server actually returned
  // some settings: /api/profile/ 500s on some instances (e.g. a user without a
  // Settings row), so the group is omitted rather than surfacing a scary error.
  const profileRows = [
    { label: 'Username', value: profile?.username || '—' },
    { label: 'Timezone', value: profile?.timezone || '—' },
    { label: 'Language', value: profile?.language || '—' },
    { label: 'Dashboard refresh', value: profile?.dashboardRefreshRate || '—' },
  ];
  const showProfileGroup =
    connection?.mode !== 'local' &&
    !!(profile?.username || profile?.timezone || profile?.language || profile?.dashboardRefreshRate);

  // Filtered in the render body, never inside a useAppStore selector, so a fresh
  // array can't drive the zustand v5 re-render loop. Both active and paused
  // treatments show here (this is where you manage them); the log picker filters.
  const selectedChild = children.find((c) => c.id === selectedChildId);
  const childTreatments = treatments.filter((c) => c.childId === selectedChildId);

  const babyLabel = selectedChild?.first ?? 'Baby';

  // Same pill switcher as the range control on the insights screen
  // ((tabs)/insights.tsx), reused inline rather than extracted since it's the
  // only other place this shape shows up.
  const tabPill = (
    <View style={{ flexDirection: 'row', backgroundColor: t.chip, borderRadius: 12, padding: 3, marginBottom: 18 }}>
      {(['general', 'baby'] as const).map((tab) => (
        <Tappable
          key={tab}
          onPress={() => setActiveTab(tab)}
          accessibilityRole="button"
          accessibilityState={{ selected: activeTab === tab }}
          style={(s) => [
            { flex: 1, paddingVertical: 8, borderRadius: 10, backgroundColor: activeTab === tab ? t.surface : 'transparent', alignItems: 'center' },
            isHovered(s) && activeTab !== tab && { backgroundColor: t.elevated },
          ]}
        >
          <Txt unselectable weight={activeTab === tab ? 700 : 600} size={13} color={activeTab === tab ? t.text : t.dim}>
            {tab === 'general' ? 'General' : babyLabel}
          </Txt>
        </Tappable>
      ))}
    </View>
  );

  // Doubles as the baby tab's switcher trigger, same avatar+name+chevron shape
  // as the Home screen header, so switching babies here feels like switching
  // them anywhere else in the app. Desktop opens the switcher as a popover next
  // to THIS row (see BottomSheet's anchorRect) rather than the screen's actual
  // bottom-left corner, which is only right for the sidebar's own child card.
  const babyHeaderRef = useRef<View>(null);
  const openSwitcherHere = () => {
    babyHeaderRef.current?.measureInWindow((x, y, width, height) => openSwitcherAt({ x, y, width, height }));
  };
  const babyHeader = (
    <View ref={babyHeaderRef} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 18 }}>
      <Tappable
        onPress={openSwitcherHere}
        accessibilityRole="button"
        accessibilityLabel={selectedChild ? `${selectedChild.first}, switch baby` : 'Switch baby'}
        style={(s) => [{ cursor: 'pointer' }, isHovered(s) && { opacity: 0.85 }]}
      >
        <Avatar child={selectedChild} size={50} radius={16} fontSize={21} />
      </Tappable>
      <Tappable
        onPress={openSwitcherHere}
        accessibilityRole="button"
        style={(s) => [{ flex: 1, cursor: 'pointer' }, isHovered(s) && { opacity: 0.85 }]}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
          <Txt weight={700} size={21} tracking={-0.3} numberOfLines={1} style={{ flexShrink: 1 }}>
            {selectedChild ? selectedChild.first : 'No baby yet'}
          </Txt>
          <Icon name="chevron-down" color={t.text} size={18} />
        </View>
      </Tappable>
    </View>
  );

  const bathSection = selectedChild && (() => {
    const rhythm = rhythmForChild(bathRhythms, selectedChild.id, legacyRhythm);
    return (
      <>
        <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
          Bath
        </Txt>
        <View style={group}>
          <View style={[row, { flexDirection: 'column', alignItems: 'stretch', gap: 11 }]}>
            <Txt weight={500} size={13} color={t.dim}>
              Full bath {bathCadencePhrase(rhythm.fullEveryDays)}, quick wash {bathCadencePhrase(rhythm.quickEveryDays)}
            </Txt>
            <CountField
              label="Full bath days"
              value={rhythm.fullEveryDays}
              min={BATH_INTERVAL_MIN}
              max={BATH_INTERVAL_MAX}
              onCommit={(n) => setBathRhythm(selectedChild.id, { fullEveryDays: n })}
            />
            <CountField
              label="Quick wash days"
              value={rhythm.quickEveryDays}
              min={BATH_INTERVAL_MIN}
              max={BATH_INTERVAL_MAX}
              onCommit={(n) => setBathRhythm(selectedChild.id, { quickEveryDays: n })}
            />
            <Txt weight={500} size={12} color={t.faint}>
              Type a number or use − and +, anywhere from {BATH_INTERVAL_MIN} to {BATH_INTERVAL_MAX}. Set one to 0 to turn
              that reminder off. The rhythm is read off the baths already logged, so a change shows up straight away in
              what&apos;s due next.
            </Txt>
          </View>
        </View>
      </>
    );
  })();

  const treatmentsSection = selectedChild && (
    <>
      <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
        Treatments
      </Txt>
      <View style={group}>
        {childTreatments.map((c, i) => (
          <Tappable
            key={c.id}
            onPress={() => openTreatmentEditor(c.id)}
            accessibilityRole="button"
            accessibilityLabel={`Edit ${c.name}`}
            style={(s) => [
              row,
              { borderBottomWidth: 1, borderBottomColor: t.line, cursor: 'pointer' },
              isHovered(s) && { backgroundColor: t.elevated },
            ]}
          >
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Txt unselectable weight={600} size={16}>
                  {c.name}
                </Txt>
                {!c.active && (
                  <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: t.elevated }}>
                    <Txt unselectable weight={700} size={11} color={t.dim}>
                      Paused
                    </Txt>
                  </View>
                )}
              </View>
              <Txt unselectable weight={500} size={13} color={t.dim} style={{ marginTop: 2 }}>
                {[treatmentDosageLabel(c), treatmentScheduleLabel(c), c.condition].filter(Boolean).join(' · ') || 'No schedule set'}
              </Txt>
            </View>
            <Icon name="chevron-right" color={t.faint} size={18} />
          </Tappable>
        ))}
        <Tappable
          onPress={() => openTreatmentEditor()}
          accessibilityRole="button"
          accessibilityLabel="Add a treatment"
          style={(s) => [row, { cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
        >
          <Icon name="plus" color={t.primary} size={18} />
          <Txt unselectable weight={600} size={16} color={t.primary} style={{ flex: 1, marginLeft: 10 }}>
            Add a treatment
          </Txt>
        </Tappable>
      </View>
      <Txt weight={500} size={12} color={t.faint} style={{ marginTop: 8, marginHorizontal: 4 }}>
        Treatments sync to Baby Buddy as tagged notes, so they follow you across devices. Doses
        save as ordinary medication entries and are matched to a treatment by name, so renaming
        one leaves its earlier doses behind.
      </Txt>
    </>
  );

  // Only reachable in local mode with zero children: onboarding otherwise
  // guarantees a selected child. The switcher sheet's own "Add a child" row
  // is the way out, so this just points at the same trigger.
  const noBabyState = !selectedChild && (
    <View style={[group, { padding: 20, alignItems: 'center', gap: 12 }]}>
      <Txt weight={600} size={15} color={t.dim} style={{ textAlign: 'center' }}>
        Add a baby to see their bath rhythm and treatments here.
      </Txt>
      <Tappable onPress={openSwitcherHere} accessibilityRole="button" accessibilityLabel="Add a baby" style={(s) => [isHovered(s) && { opacity: 0.85 }]}>
        <Txt unselectable weight={700} size={15} color={t.primary}>
          Add a baby
        </Txt>
      </Tappable>
    </View>
  );

  const babyBody = (
    <>
      {babyHeader}
      {noBabyState}
      {bathSection}
      {treatmentsSection}
    </>
  );

  const generalBody = (
    <>
      <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, marginTop: 4, textTransform: 'uppercase' }}>
        Appearance
      </Txt>
      <View style={group}>
        <Tappable
          onPress={toggleTheme}
          accessibilityRole="switch"
          accessibilityLabel="Night mode"
          accessibilityState={{ checked: themeMode === 'dark' }}
          style={(s) => [
            row,
            { borderBottomWidth: 1, borderBottomColor: t.line, cursor: 'pointer' },
            isHovered(s) && { backgroundColor: t.elevated },
          ]}
        >
          <Txt unselectable weight={600} size={16} style={{ flex: 1 }}>
            Night mode
          </Txt>
          <Toggle on={themeMode === 'dark'} />
        </Tappable>
        <View style={[row, { borderBottomWidth: __DEV__ ? 1 : 0, borderBottomColor: t.line }]}>
          {/* Baby Buddy stores bare numbers, so this names their unit rather than
              converting them: other clients write in whatever the family types. */}
          <View style={{ flex: 1 }}>
            <Txt weight={600} size={16}>
              Units
            </Txt>
            <Txt weight={500} size={13} color={t.dim} style={{ marginTop: 2 }}>
              What you record in Baby Buddy. Changes labels only.
            </Txt>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {(['metric', 'imperial'] as const).map((sys) => (
              <Chip
                key={sys}
                label={sys === 'metric' ? 'Metric' : 'Imperial'}
                color={t.primary}
                selected={unitSystem === sys}
                onPress={() => setUnitSystem(sys)}
                padH={13}
                padV={7}
                fontSize={13.5}
              />
            ))}
          </View>
        </View>
        {__DEV__ && (
          <Tappable
            onPress={toggleOffline}
            accessibilityRole="switch"
            accessibilityLabel="Simulate offline"
            accessibilityState={{ checked: simulateOffline }}
            style={(s) => [row, { cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
          >
            <Txt unselectable weight={600} size={16} style={{ flex: 1 }}>
              Simulate offline
            </Txt>
            <Toggle on={simulateOffline} />
          </Tappable>
        )}
      </View>

      <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
        Home
      </Txt>
      <View style={group}>
        <Tappable
          onPress={() => router.navigate('/settings/home')}
          accessibilityRole="button"
          accessibilityLabel="Home cards"
          style={(s) => [row, { cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
        >
          <View style={{ flex: 1 }}>
            <Txt unselectable weight={600} size={16}>
              Home cards
            </Txt>
            <Txt unselectable weight={500} size={13} color={t.dim} style={{ marginTop: 2 }}>
              {`${visibleActivities(hiddenActivities).length} of ${ALL_ACTIVITIES.length} shown`}
            </Txt>
          </View>
          <Icon name="chevron-right" color={t.faint} size={18} />
        </Tappable>
      </View>

      <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
        Sleep
      </Txt>
      <View style={group}>
        {/* A sleep is pre-set to Nap when it STARTS inside this window. Start
            inclusive, end exclusive, and a start later than the end wraps
            midnight, so an "inverted" pair still means something. */}
        <View style={[row, { flexDirection: 'column', alignItems: 'stretch', gap: 11, borderBottomWidth: 1, borderBottomColor: t.line }]}>
          <View>
            <Txt weight={600} size={16}>
              Naps
            </Txt>
            <Txt weight={500} size={13} color={t.dim} style={{ marginTop: 2 }}>
              {napWindowStartMin === napWindowEndMin
                ? 'No nap window, so every sleep starts as night sleep'
                : `Sleep starting between ${fmtMinuteOfDay(napWindowStartMin)} and ${fmtMinuteOfDay(napWindowEndMin)} is a nap`}
            </Txt>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <ClockField
              label="Naps start"
              value={napWindowStartMin}
              onCommit={(m) => setNapWindow(m, napWindowEndMin)}
            />
            <ClockField
              label="Naps end"
              value={napWindowEndMin}
              onCommit={(m) => setNapWindow(napWindowStartMin, m)}
            />
          </View>
          <Txt weight={500} size={12} color={t.faint}>
            24-hour clock: type 7 for 07:00, or 1930 for 19:30. Only affects new entries. Sleep
            already logged keeps whatever it was saved as.
          </Txt>
        </View>

        <View style={[row, { flexDirection: 'column', alignItems: 'stretch', gap: 11 }]}>
          <View>
            <Txt weight={600} size={16}>
              Day starts at
            </Txt>
            <Txt weight={500} size={13} color={t.dim} style={{ marginTop: 2 }}>
              The 24-hour window for the Rhythm graph, its trends, and the daily sleep total on Home
            </Txt>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {[19, 12, 7, 0].map((h) => (
              <Chip
                key={h}
                label={capitalize(fmtDayStartHour(h))}
                color={t.primary}
                selected={rhythmOriginHour === h}
                onPress={() => setRhythmOriginHour(h)}
                padH={13}
                padV={7}
                fontSize={13.5}
              />
            ))}
          </View>
        </View>
      </View>

      {/* Scheduled reminders only fire on Android (permission.ts's stub is a
          permanent no off it), so elsewhere the row would link to a dead screen. */}
      {Platform.OS === 'android' && (
        <>
          <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
            Reminders
          </Txt>
          <View style={group}>
            <Tappable
              onPress={() => router.navigate('/settings/notifications')}
              accessibilityRole="button"
              accessibilityLabel="Notifications"
              style={(s) => [row, { cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
            >
              <Txt unselectable weight={600} size={16} style={{ flex: 1 }}>
                Notifications
              </Txt>
              <Icon name="chevron-right" color={t.faint} size={18} />
            </Tappable>
          </View>
        </>
      )}

      {showProfileGroup && (
        <>
          <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
            Baby Buddy
          </Txt>
          <View style={group}>
            {profileRows.map((r, i) => (
              <View
                key={r.label}
                style={[row, i < profileRows.length - 1 && { borderBottomWidth: 1, borderBottomColor: t.line }]}
              >
                <Txt weight={600} size={16} style={{ flex: 1 }}>
                  {r.label}
                </Txt>
                <Txt weight={500} size={13} color={t.dim}>
                  {r.value}
                </Txt>
              </View>
            ))}
          </View>
        </>
      )}

      <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
        Server
      </Txt>
      <View style={group}>
        <View style={[row, { borderBottomWidth: 1, borderBottomColor: t.line }]}>
          <Txt weight={600} size={16} style={{ flex: 1 }}>
            Network
          </Txt>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Txt weight={500} size={13} color={t.dim}>
              {networkOnline ? 'Online' : 'Offline'}
            </Txt>
            <View style={{ width: 9, height: 9, borderRadius: 99, backgroundColor: networkOnline ? '#5FB39B' : '#E2B554' }} />
          </View>
        </View>
        <View style={[row, { borderBottomWidth: 1, borderBottomColor: t.line }]}>
          <View style={{ flex: 1 }}>
            <Txt weight={600} size={16}>
              {host}
            </Txt>
            <Txt weight={500} size={13} color={t.dim} style={{ marginTop: 2 }}>
              {tokenMask}
            </Txt>
          </View>
          <View style={{ width: 9, height: 9, borderRadius: 99, backgroundColor: '#5FB39B' }} />
        </View>
        {/* Only in server mode: local mode never queues anything. The ROUTE still
            renders there with its own empty state, so a typed /settings/queue
            does not dead-end. */}
        {selectServerMode({ connection }) && (
          <Tappable
            onPress={() => router.navigate('/settings/queue')}
            accessibilityRole="button"
            accessibilityLabel="Offline queue"
            style={(s) => [
              row,
              { borderBottomWidth: 1, borderBottomColor: t.line, cursor: 'pointer' },
              isHovered(s) && { backgroundColor: t.elevated },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Txt unselectable weight={600} size={16}>
                Offline queue
              </Txt>
              {/* `queueCount`, not `selectPendingCount`: this row points at a screen
                  showing the write queue alone, and the banners' pending figure
                  counts unsynced measurements on top of it. */}
              <Txt unselectable weight={500} size={12.5} color={t.dim} style={{ marginTop: 2 }}>
                {queueCount === 0 ? 'Nothing waiting to upload' : `${entryCountLabel(queueCount)} waiting to upload`}
              </Txt>
            </View>
            <Icon name="chevron-right" color={t.faint} size={18} />
          </Tappable>
        )}
        {/* Server mode only: a periodic pull is meaningless without a server. */}
        {selectServerMode({ connection }) && (
          <>
            <Tappable
              onPress={() => setAutoRefreshEnabled(!autoRefreshEnabled)}
              accessibilityRole="switch"
              accessibilityLabel="Auto-refresh"
              accessibilityState={{ checked: autoRefreshEnabled }}
              style={(s) => [
                row,
                { borderBottomWidth: 1, borderBottomColor: t.line, cursor: 'pointer' },
                isHovered(s) && { backgroundColor: t.elevated },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Txt unselectable weight={600} size={16}>
                  Auto-refresh
                </Txt>
                <Txt unselectable weight={500} size={12.5} color={t.dim} style={{ marginTop: 2 }}>
                  {autoRefreshEnabled
                    ? `Pulls changes made on other devices every ${autoRefreshIntervalSec} s`
                    : 'Off. Changes from other devices appear when the app regains focus or on a manual refresh'}
                </Txt>
              </View>
              <Toggle on={autoRefreshEnabled} />
            </Tappable>
            {autoRefreshEnabled && (
              <View
                style={[
                  row,
                  { flexDirection: 'column', alignItems: 'stretch', gap: 11, borderBottomWidth: 1, borderBottomColor: t.line },
                ]}
              >
                <CountField
                  label="Interval (seconds)"
                  value={autoRefreshIntervalSec}
                  min={AUTO_REFRESH_INTERVAL_MIN_SEC}
                  max={AUTO_REFRESH_INTERVAL_MAX_SEC}
                  onCommit={(n) => setAutoRefreshInterval(n)}
                />
                <Txt weight={500} size={12} color={t.faint}>
                  How often the app checks the server. Lower values sync sooner but ask more of the server.
                </Txt>
              </View>
            )}
          </>
        )}
        {connection?.mode === 'local' && (
          <Tappable
            onPress={openAdopt}
            accessibilityRole="button"
            style={(s) => [row, { borderBottomWidth: connection?.mode === 'local' ? 0 : 1, borderBottomColor: t.line, cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
          >
            <View style={{ flex: 1 }}>
              <Txt unselectable weight={600} size={16} color={t.primary}>
                Connect Baby Buddy
              </Txt>
              <Txt unselectable weight={500} size={12.5} color={t.dim} style={{ marginTop: 2 }}>
                {children.length} {children.length === 1 ? 'child' : 'children'} · {entries.length}{' '}
                {entries.length === 1 ? 'entry' : 'entries'} stored on this device
              </Txt>
            </View>
          </Tappable>
        )}
        {/* Confirms instead of disconnecting on the spot: disconnect() clears the
            write queue and the offline op-log, which exist nowhere else, so the
            loss has to be stated with counts before it can happen. */}
        {connection?.mode !== 'local' && (
          <Tappable
            onPress={() => setConfirmDisconnect(true)}
            accessibilityRole="button"
            accessibilityLabel="Reconnect / change server"
            style={(s) => [row, { cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
          >
            <Txt unselectable weight={600} size={16} color={t.primary} style={{ flex: 1 }}>
              Reconnect / change server
            </Txt>
          </Tappable>
        )}
      </View>

      <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ ...sectionLabel, textTransform: 'uppercase' }}>
        Help
      </Txt>
      <View style={group}>
        <Tappable
          onPress={() => router.push('/tour')}
          accessibilityRole="button"
          style={(s) => [row, { cursor: 'pointer' }, isHovered(s) && { backgroundColor: t.elevated }]}
        >
          <Txt unselectable weight={600} size={16} color={t.primary} style={{ flex: 1 }}>
            How Budkin works
          </Txt>
          <Icon name="chevron-right" color={t.faint} size={18} />
        </Tappable>
      </View>

      {/* Which build this is. Nothing else in the app can answer that, and a stale
          install or a container left on an old image are otherwise invisible. */}
      <Txt weight={500} size={12.5} color={t.faint} style={{ textAlign: 'center', marginTop: 18, marginBottom: 4 }}>
        {versionLabel(Constants.expoConfig?.extra?.version)}
      </Txt>
    </>
  );

  const body = (
    <>
      {tabPill}
      {activeTab === 'general' ? generalBody : babyBody}
    </>
  );

  // A sibling of the scroll container, never part of `body`: BottomSheet
  // absolute-fills its parent, and inside the ScrollView that parent is the scroll
  // CONTENT, so the sheet would land wherever the user last scrolled to instead of
  // over the screen. Mounted conditionally so its exit animation runs.
  const confirmSheet = confirmDisconnect ? (
    <ConfirmDisconnectSheet
      onConfirm={() => {
        disconnect();
        if (router.canDismiss()) router.dismissAll();
        router.replace('/onboarding');
      }}
      onCancel={() => setConfirmDisconnect(false)}
    />
  ) : null;

  if (desktop)
    return (
      <>
        <DesktopPage maxWidth={560}>{body}</DesktopPage>
        {confirmSheet}
      </>
    );

  return (
    <>
      <ScrollView
        style={{ flex: 1, backgroundColor: t.bg }}
        contentContainerStyle={{ paddingTop: insets.top + 8, paddingHorizontal: 18, paddingBottom: insets.bottom + 24 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4, marginBottom: 14 }}>
          <IconButton name="chevron-left" color={t.text} onPress={() => backOr()} accessibilityLabel="Back" />
          <Txt weight={800} size={27} tracking={-0.6}>
            Settings
          </Txt>
        </View>
        {body}
      </ScrollView>
      {confirmSheet}
    </>
  );
}
