import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, RefreshControl, SectionList, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { isHovered } from '@/components/hover';
import { Icon } from '@/components/Icon';
import { Tappable } from '@/components/press';
import { Txt } from '@/components/Txt';
import { TimelineEntry } from '@/features/activity/TimelineEntry';
import { childAttribution } from '@/features/activity/childAttribution';
import { activityOptions, dayOptions, filterItems, type TimelineFilter } from '@/features/activity/filter';
import { groupByDay, isTimer, type TimelineItem } from '@/features/activity/groupByDay';
import {
  HistoryFilterChips,
  HistoryFilterSheets,
  type OpenFilterSheet,
} from '@/features/activity/HistoryFilters';
import { isItemQueued, queuedIdSet } from '@/features/activity/queuedMarker';
import { useWebPullToRefresh } from '@/features/dashboard/useWebPullToRefresh';
import { eligibleTargetChildren } from '@/lib/logTargets';
import { useDesktopShell } from '@/shell/useDesktopShell';
import { entriesForChild, selectServerMode, timersForChild } from '@/store/selectors';
import { useAppStore } from '@/store/useAppStore';
import { useTheme } from '@/theme/useTheme';

const isActivity = (e: { type: string }) => e.type !== 'note' && e.type !== 'milestone';

export default function History() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const desktop = useDesktopShell();
  const entries = useAppStore((s) => s.entries);
  const timers = useAppStore((s) => s.timers);
  const selectedChildId = useAppStore((s) => s.selectedChildId);
  // A visited tab stays mounted. Relative labels only change by the minute;
  // selecting that minute here keeps the list off the one-second render loop.
  const nowMinute = useAppStore((s) => Math.floor(s.now / 60000));
  const now = nowMinute * 60000;
  const child = useAppStore((s) => s.children.find((c) => c.id === s.selectedChildId));
  // Raw array, derived below in the render body: `eligibleTargetChildren` returns a fresh
  // array, so a selector wrapping it would loop forever under zustand v5.
  const children = useAppStore((s) => s.children);
  const openSwitcher = useAppStore((s) => s.openSwitcher);
  const openEdit = useAppStore((s) => s.openEdit);
  const openTimerEdit = useAppStore((s) => s.openTimerEdit);
  const refresh = useAppStore((s) => s.refresh);
  const loadOlderHistory = useAppStore((s) => s.loadOlderHistory);
  const historySinceMs = useAppStore((s) => s.historySinceMs);
  const historyHasOlder = useAppStore((s) => s.historyHasOlder);
  const historyLoadingOlder = useAppStore((s) => s.historyLoadingOlder);
  const historyOlderError = useAppStore((s) => s.historyOlderError);
  // Raw array, never a Set built inside a selector, for the same zustand reason.
  const queuedIds = useAppStore((s) => s.queuedIds);
  const connection = useAppStore((s) => s.connection);
  // The shared predicate, so this screen's queued markers cannot disagree with the
  // offline banners about what mode the app is in.
  const serverMode = selectServerMode({ connection });
  const queued = useMemo(() => queuedIdSet(queuedIds, serverMode), [queuedIds, serverMode]);

  // Native uses RefreshControl, touch-web a custom gesture, mouse-web nothing.
  const canPullToRefresh = Platform.OS !== 'web';
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    refresh().finally(() => setRefreshing(false));
  }, [refresh]);
  const scrollRef = useRef<SectionList<TimelineItem, { label: string }> | null>(null);
  const webPull = useWebPullToRefresh(scrollRef, refresh);

  // The household view is session-local, like the filters below: a way to read the list
  // you are looking at now, not a preference to carry into the next launch. Offered only
  // from two children who can OWN activity, since counting an expecting child would offer
  // a toggle that adds no rows.
  const householdChildren = useMemo(() => eligibleTargetChildren(children), [children]);
  const canShowHousehold = householdChildren.length > 1;
  const [household, setHousehold] = useState(false);
  // Gated rather than reset, so deleting a sibling falls back to the single-child view
  // and re-adding one restores the choice, instead of a stale `true` rendering an
  // unattributed list with no chip left to explain it.
  const showHousehold = household && canShowHousehold;

  // General notes live in the same shared array, for queue/undo/sync reuse, but have
  // their own tab.
  // Running timers belong here too. Marking a logged entry "still ongoing" converts it
  // into a timer, so without this the row would vanish from the list it was marked in.
  //
  // Built per child through the same two scoping helpers in both modes, rather than by
  // dropping the filters in household view, so the per-child rules stay in force:
  // `timersForChild` refuses an unowned timer, which here would draw a chipless row in an
  // attributed list, and `entriesForChild` refuses an entry whose child it cannot
  // resolve. `groupByDay` sorts, so assembling child by child costs no ordering.
  const items = useMemo(
    () => showHousehold
      ? householdChildren.flatMap((c) => [...entriesForChild(entries, c.id).filter(isActivity), ...timersForChild(timers, c.id)])
      : [...entriesForChild(entries, selectedChildId).filter(isActivity), ...timersForChild(timers, selectedChildId)],
    [showHousehold, householdChildren, entries, timers, selectedChildId],
  );

  // Each option list is narrowed by the OTHER half of the filter, so no combination
  // reachable from the UI can come back empty. One can still empty out under the user,
  // say a refresh dropping the selected day, hence the no-matches state below.
  const [filter, setFilter] = useState<TimelineFilter>({ day: null, types: [] });
  // Lives here, not in the chip row, because the two sheets have to be mounted outside
  // the scroll container the chips sit in.
  const [filterSheet, setFilterSheet] = useState<OpenFilterSheet>(null);
  // Tabs stay mounted, so a sheet left open here would swallow Android back on another tab.
  useFocusEffect(useCallback(() => () => setFilterSheet(null), []));
  const dayChoices = useMemo(() => dayOptions(filterItems(items, { day: null, types: filter.types }), now), [items, filter.types, now]);
  const activityChoices = useMemo(() => activityOptions(filterItems(items, { day: filter.day, types: [] })), [items, filter.day]);
  const visible = useMemo(() => filterItems(items, filter), [items, filter]);
  const sections = useMemo(() => groupByDay(visible, now).map((g) => ({ label: g.label, data: g.items })), [visible, now]);
  const canLoadOlder = serverMode && historySinceMs != null && historyHasOlder && !filter.day;
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!canLoadOlder || historyLoadingOlder || historyOlderError) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    if (contentOffset.y > 0 && contentOffset.y + layoutMeasurement.height >= contentSize.height - 360) {
      void loadOlderHistory();
    }
  }, [canLoadOlder, historyLoadingOlder, historyOlderError, loadOlderHistory]);

  // A running timer counts as logged, so the empty state stays away while one is going.
  const empty = items.length === 0;
  const listHeader = (
    <View style={{ width: '100%', maxWidth: desktop ? 600 : undefined, alignSelf: 'center' }}>
      {!desktop && (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 4, paddingBottom: 16 }}>
          <Txt weight={800} size={27} tracking={-0.6}>History</Txt>
          <Tappable
            onPress={openSwitcher}
            accessibilityRole="button"
            accessibilityLabel={child ? `${child.first}, switch child` : 'Switch child'}
            style={(s) => [{ cursor: 'pointer' }, isHovered(s) && { opacity: 0.85 }]}
          >
            <Avatar child={child} size={38} radius={12} fontSize={16} />
          </Tappable>
        </View>
      )}
      {/* Rendered whenever there is either something to filter or a household to switch
          to: a child with nothing logged is precisely when someone wants to see the rest
          of the household. `showFilters` then hides the day and activity chips, which
          would open sheets with no options in them. */}
      {(!empty || canShowHousehold) && (
        <HistoryFilterChips
          filter={filter}
          now={now}
          onOpen={setFilterSheet}
          onChange={setFilter}
          // null offers no toggle at all. The label names the current state, as the day
          // and activity chips beside it do.
          household={canShowHousehold ? showHousehold : null}
          householdLabel={showHousehold ? 'Everyone' : (child?.first ?? 'This child')}
          onToggleHousehold={() => setHousehold((v) => !v)}
          showFilters={!empty}
        />
      )}
      {empty ? (
        <View style={{ alignItems: 'center', paddingVertical: 64, paddingHorizontal: 24, gap: 14 }}>
          <View style={{ width: 72, height: 72, borderRadius: 22, backgroundColor: t.chip, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="list" color={t.faint} size={34} />
          </View>
          <Txt weight={700} size={18}>
            {canLoadOlder
              ? 'No recent entries'
              : showHousehold ? 'Nothing logged yet' : `Nothing logged for ${child?.first ?? 'this child'}`}
          </Txt>
          {/* A parent who has just added a second child would otherwise read this as
              "the app has nothing" rather than "this child has nothing". */}
          <Txt weight={500} size={14} color={t.dim} style={{ textAlign: 'center', maxWidth: 240, lineHeight: 20 }}>
            {canLoadOlder
              ? 'Load older entries below to keep looking through the timeline.'
              : !showHousehold && canShowHousehold
              ? 'Switch to Everyone above to see the rest of the household, or tap a big button on Home to log something.'
              : 'Your timeline fills up as you log feedings, sleep and diapers. Tap a big button on Home to start.'}
          </Txt>
        </View>
      ) : visible.length === 0 ? (
        <View style={{ alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 12 }}>
          <Txt weight={700} size={16}>
            Nothing to show here
          </Txt>
          {/* Not spelled out per filter: the only way to reach this state is the data
              moving underneath a selection, since the two option lists narrow
              symmetrically and cannot offer an empty combination. */}
          <Txt weight={500} size={14} color={t.dim} style={{ textAlign: 'center', maxWidth: 260, lineHeight: 20 }}>
            Nothing here matches the current filter.
          </Txt>
          <Tappable
            // Spelled out in full, as the twin literal in `HistoryFilterChips` is, so
            // neither touches the household toggle: clearing a day and an activity must
            // not also throw the user back to one child. That is why the toggle is not
            // part of `TimelineFilter`.
            onPress={() => setFilter({ day: null, types: [] })}
            accessibilityRole="button"
            style={(s) => [
              { marginTop: 2, backgroundColor: t.primary, borderRadius: 14, paddingVertical: 11, paddingHorizontal: 22, cursor: 'pointer' },
              isHovered(s) && { boxShadow: t.shadow },
            ]}
          >
            <Txt unselectable weight={700} size={14} color={t.onPrimary}>
              Clear filters
            </Txt>
          </Tappable>
        </View>
      ) : null}
    </View>
  );
  const listFooter = (
    <View style={{ width: '100%', maxWidth: desktop ? 600 : undefined, alignSelf: 'center' }}>
      {canLoadOlder && (
        <View style={{ alignItems: 'center', paddingVertical: 20 }}>
          {historyLoadingOlder ? (
            <ActivityIndicator color={t.dim} accessibilityLabel="Loading older entries" />
          ) : (
            <Tappable
              onPress={() => void loadOlderHistory()}
              accessibilityRole="button"
              style={{ paddingVertical: 10, paddingHorizontal: 18, cursor: 'pointer' }}
            >
              <Txt weight={600} size={14} color={t.primary}>
                {historyOlderError ? 'Retry loading older entries' : 'Load older entries'}
              </Txt>
            </Tappable>
          )}
        </View>
      )}
    </View>
  );

  // A sibling of the scroll container on both layouts, never inside it: a sheet positions
  // itself against its nearest positioned ancestor, which inside the list would be the
  // scrolled content rather than the screen.
  const filterSheets = (
    <HistoryFilterSheets
      open={filterSheet}
      onClose={() => setFilterSheet(null)}
      days={dayChoices}
      activities={activityChoices}
      filter={filter}
      onChange={setFilter}
    />
  );

  const list = (
    <SectionList
      ref={desktop ? undefined : scrollRef}
      sections={sections}
      keyExtractor={(item) => isTimer(item) ? `timer:${item.id}` : item.id}
      stickySectionHeadersEnabled={false}
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={5}
      onScroll={onScroll}
      scrollEventThrottle={200}
      style={{ flex: 1, backgroundColor: t.bg }}
      contentContainerStyle={{ paddingTop: desktop ? 6 : insets.top + 8, paddingBottom: desktop ? 36 : 24, paddingHorizontal: desktop ? 32 : 0 }}
      refreshControl={!desktop && canPullToRefresh ? (
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={t.dim}
          colors={['#E2B554']}
          progressViewOffset={insets.top}
        />
      ) : undefined}
      ListHeaderComponent={listHeader}
      ListFooterComponent={listFooter}
      renderSectionHeader={({ section }) => (
        <View style={{ width: '100%', maxWidth: desktop ? 600 : undefined, alignSelf: 'center' }}>
          <Txt weight={700} size={12.5} color={t.faint} tracking={0.8} style={{ marginHorizontal: 22, marginBottom: 6, textTransform: 'uppercase' }}>
            {section.label}
          </Txt>
        </View>
      )}
      renderSectionFooter={() => <View style={{ height: 14 }} />}
      renderItem={({ item, index, section }) => (
        <View style={{ width: '100%', maxWidth: desktop ? 600 : undefined, alignSelf: 'center' }}>
          {/* A timer needs the running-timer editor; openEdit only searches entries. */}
          <TimelineEntry
            item={item}
            now={now}
            onPress={() => (isTimer(item) ? openTimerEdit(item.id) : openEdit(item.id))}
            isFirst={index === 0}
            isLast={index === section.data.length - 1}
            queued={isItemQueued(item, queued)}
            child={showHousehold ? childAttribution(item.childId, children) : undefined}
          />
        </View>
      )}
    />
  );

  if (desktop) return <View style={{ flex: 1 }}>{list}{filterSheets}</View>;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {webPull.enabled && (
        <Animated.View
          pointerEvents="none"
          style={[
            { position: 'absolute', top: insets.top - 6, left: 0, right: 0, alignItems: 'center', zIndex: 25 },
            webPull.style,
          ]}
        >
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 99,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: t.surface,
              borderWidth: 1,
              borderColor: t.line,
              boxShadow: t.shadow,
            }}
          >
            {webPull.refreshing ? (
              <ActivityIndicator color={t.dim} />
            ) : (
              <Animated.View style={webPull.glyphStyle}>
                <Icon name="chevron-down" color={t.dim} size={22} />
              </Animated.View>
            )}
          </View>
        </Animated.View>
      )}

      {list}

      {filterSheets}
    </View>
  );
}
