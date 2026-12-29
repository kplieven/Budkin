import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  carryOverIncomplete,
  mergeHeldBackEntries,
  mergeQueuedEntries,
  mergeUnsynced,
  reconcileChildren,
  remapChildIds,
  resetQueueRetryForTests,
  resetTimerRetryForTests,
  useAppStore,
  visibleTags,
} from '@/store/useAppStore';
import { BATH_RHYTHM_DEFAULT, entriesForChild, isActive, LAST_FEED_DEFAULT, selectPendingCount, teDurationMin, teEnd, teStart } from '@/store/selectors';
import { useUnitsNotice } from '@/features/unitsNotice/unitsNotice';
import { CHILD_COLORS } from '@/lib/color';
import { olderHistorySince } from '@/lib/historyRange';
import { ApiError } from '@/api/client';
import { DEMO_TAGS } from '@/data/seed';
import { loadConnection, saveConnection } from '@/data/storage';
import {
  deleteEntryFromServer,
  deleteTimerFromServer,
  loadFromServer,
  loadNotesForChild,
  loadInsightsHistory,
  loadProfileFromServer,
  loadTagsFromServer,
  pushChildToServer,
  pushEntryToServer,
  pushTimerToServer,
  serverHasData,
  updateChildOnServer,
  updateEntryOnServer,
  updateTimerOnServer,
} from '@/data/repository';
import { matchServerChild, uploadUnsynced } from '@/data/sync';
import { savePrefs } from '@/data/prefs';
import { saveTimers } from '@/data/timers';
import {
  clearEntities,
  loadEntities,
  saveChildren,
  saveEntries,
  saveLastFeed,
} from '@/data/entityStore';
import { enqueueEntries, enqueueEntry } from '@/data/queue';
import { addPendingOp, clearPendingOps } from '@/data/pendingOps';
import type { PendingOp } from '@/data/pendingOps';
import { encodeTimerName, serverTimerToTimer } from '@/data/serverTimers';
import { clearAdoptTarget, loadAdoptTarget, saveAdoptTarget } from '@/data/adoptTarget';
import type { Child, Treatment, Entry, FeedMethod, FeedType, Measurement, MilestoneEntry, Profile, PhotoChange, Tag, Timer } from '@/types/models';
import type { LoadSlice } from '@/data/repository';

// Shared mock state (hoisted so the vi.mock factories can close over it).
const h = vi.hoisted(() => ({
  q: [] as unknown[],
  timers: [] as unknown[],
  servers: [] as unknown[],
  pushed: [] as unknown[],
  /** The `childServerId` each `pushEntryToServer` call went out with: what decides
   *  which child the server row lands under. */
  pushedChildServerIds: [] as unknown[],
  updated: [] as unknown[],
  deleted: [] as unknown[],
  measPushed: [] as unknown[],
  measUpdated: [] as unknown[],
  measDeleted: [] as unknown[],
  treatmentPushed: [] as unknown[],
  treatmentUpdated: [] as unknown[],
  treatmentDeleted: [] as unknown[],
  treatmentPushFails: false,
  genderWritten: [] as unknown[],
  bathRhythmWritten: [] as unknown[],
  bathRhythmWriteFails: false,
  genderWriteFails: false,
  childPushed: [] as unknown[],
  childUpdated: [] as unknown[],
  childDeleted: [] as unknown[],
  childPushChange: [] as unknown[],
  childUpdateChange: [] as unknown[],
  timerPushed: [] as unknown[],
  timerUpdated: [] as unknown[],
  timerDeleted: [] as unknown[],
  /** How many `pushTimerToServer` calls throw before one succeeds: a server that
   *  drops the create, leaving a timer unsynced with nothing scheduled to retry. */
  timerPushFails: 0,
  /** The entry twin of `timerPushFails`: a server that refuses the write the moment
   *  it is made but accepts the identical payload seconds later. */
  entryPushFails: 0,
  pendingOps: [] as unknown[],
  pendingPhotos: {} as Record<string, unknown>,
  discardedPhotos: [] as string[],
  sweptKeeps: [] as string[][],
  /** Makes `reopenPhotoFile` report the file as gone. */
  photoFileMissing: false,
  adoptTarget: null as string | null,
  pushFails: false,
  childDeleteFails: false,
  /** serverId -> the slug the fake server currently holds. Seed it to opt a test
   *  into slug-accurate PATCH behaviour; empty means the permissive mock. */
  childSlugOnServer: {} as Record<string, string>,
  profile: { username: 'alex', timezone: 'UTC', language: 'en', dashboardRefreshRate: undefined } as unknown,
  profileFails: false,
  tags: [{ name: 'Fussy', color: '#f80' }, { name: 'Sleepy' }] as unknown,
  tagsFails: false,
  prefs: {} as Record<string, unknown>,
  milestonePrompts: {} as Record<string, string[]>,
  treatments: [] as unknown[],
  bathRhythms: {} as Record<string, unknown>,
  /** Which server (or 'local') the persisted entities belong to. Null models an
   *  install that predates the key. */
  entityOrigin: null as string | null,
}));

// Hoisted so the repository mock factory (also hoisted) can reference it.
const SERVER_PIC = vi.hoisted(() => 'https://srv.example/media/child/xyz.jpg');
const SERVER_SLUG = vi.hoisted(() => 'nova-o');

vi.mock('@/data/storage', () => ({
  saveConnection: vi.fn(async () => {}),
  loadConnection: vi.fn(async () => null),
  clearConnection: vi.fn(async () => {}),
}));

vi.mock('@/data/servers', () => ({
  loadServers: vi.fn(async () => h.servers),
  persistServers: vi.fn(async (list: unknown[]) => {
    h.servers = list;
  }),
  // simple URL-equality stand-ins (the store tests use identical URLs)
  upsertServer: (list: any[], server: any) => {
    const rest = list.filter((s) => s.serverUrl !== server.serverUrl);
    return [server, ...rest].slice(0, 6);
  },
  removeServer: (list: any[], url: string) => list.filter((s) => s.serverUrl !== url),
}));

vi.mock('@/data/queue', () => ({
  loadQueue: vi.fn(async () => h.q),
  saveQueue: vi.fn(async (x: unknown[]) => {
    h.q = x;
  }),
  enqueueEntry: vi.fn(async (e: unknown) => {
    h.q = [...h.q, e];
    return h.q;
  }),
  enqueueEntries: vi.fn(async (es: unknown[]) => {
    if (es.length > 0) h.q = [...h.q, ...es];
    return h.q;
  }),
  removeQueuedEntry: vi.fn(async (id: string) => {
    const removed = (h.q as { id: string }[]).find((e) => e.id === id) ?? null;
    h.q = (h.q as { id: string }[]).filter((e) => e.id !== id);
    return { removed, queue: h.q };
  }),
  updateQueuedEntry: vi.fn(async (e: { id: string }) => {
    const updated = (h.q as { id: string }[]).some((x) => x.id === e.id);
    if (updated) h.q = (h.q as { id: string }[]).map((x) => (x.id === e.id ? e : x));
    return { updated, queue: h.q };
  }),
  clearQueue: vi.fn(async () => {
    h.q = [];
  }),
}));

vi.mock('@/data/timers', () => ({
  loadTimers: vi.fn(async () => h.timers),
  saveTimers: vi.fn(async (t: unknown[]) => {
    h.timers = t;
  }),
  clearTimers: vi.fn(async () => {
    h.timers = [];
  }),
}));

// Defaults to "nothing persisted yet" (null); individual tests override via
// mockResolvedValueOnce to simulate a restart with saved data.
vi.mock('@/data/entityStore', () => ({
  loadEntities: vi.fn(async () => null),
  loadEntityOrigin: vi.fn(async () => h.entityOrigin),
  saveChildren: vi.fn(async () => {}),
  saveEntityOrigin: vi.fn(async (origin: string) => {
    h.entityOrigin = origin;
  }),
  saveEntries: vi.fn(async () => {}),
  saveMeasurements: vi.fn(async () => {}),
  saveSelectedChildId: vi.fn(async () => {}),
  saveLastFeed: vi.fn(async () => {}),
  // Faithful to the real module: the origin is paired with the data it labels, so
  // clearing the entities clears the label too.
  clearEntities: vi.fn(async () => {
    h.entityOrigin = null;
  }),
}));

// Every AsyncStorage-backed module here is mocked for the same reason: without
// it the node test env pulls in the native module and the suite breaks.
vi.mock('@/data/prefs', () => ({
  loadPrefs: vi.fn(async () => h.prefs),
  savePrefs: vi.fn(async () => {}),
}));

vi.mock('@/data/milestonePrompts', () => ({
  loadMilestonePrompts: vi.fn(async () => h.milestonePrompts),
  saveMilestonePrompts: vi.fn(async (m: Record<string, string[]>) => {
    h.milestonePrompts = m;
  }),
}));

// `h.treatments` mirrors the stored list so the persistence subscribe can be observed.
vi.mock('@/data/treatments', () => ({
  loadTreatments: vi.fn(async () => h.treatments),
  saveTreatments: vi.fn(async (c: unknown[]) => {
    h.treatments = c;
  }),
  clearTreatments: vi.fn(async () => {
    h.treatments = [];
  }),
}));

vi.mock('@/data/bathRhythm', () => ({
  loadBathRhythms: vi.fn(async () => h.bathRhythms),
  saveBathRhythms: vi.fn(async (m: Record<string, unknown>) => {
    h.bathRhythms = m;
  }),
}));

vi.mock('@/data/repository', () => ({
  NOTES_PAGE_SIZE: 20,
  loadNotesForChild: vi.fn(async () => ({ notes: [], hasMore: false })),
  loadFromServer: vi.fn(async () => ({
    children: [],
    entries: [],
    timers: [],
    selectedChildId: '',
    lastFeed: {},
    measurements: [],
    treatments: [],
  })),
  pushEntryToServer: vi.fn(async (_conn: unknown, e: unknown, childServerId: unknown) => {
    if (h.pushFails) throw new Error('net');
    if (h.entryPushFails > 0) {
      h.entryPushFails -= 1;
      throw new Error('net');
    }
    h.pushed.push(e);
    h.pushedChildServerIds.push(childServerId);
    return 999;
  }),
  updateEntryOnServer: vi.fn(async (_c: unknown, e: unknown) => {
    h.updated.push(e);
  }),
  deleteEntryFromServer: vi.fn(async (_c: unknown, type: unknown, id: unknown) => {
    h.deleted.push({ type, id });
  }),
  pushMeasurementToServer: vi.fn(async (_c: unknown, m: unknown) => {
    h.measPushed.push(m);
    return 888;
  }),
  updateMeasurementOnServer: vi.fn(async (_c: unknown, m: unknown) => {
    h.measUpdated.push(m);
  }),
  deleteMeasurementFromServer: vi.fn(async (_c: unknown, kind: unknown, id: unknown) => {
    h.measDeleted.push({ kind, id });
  }),
  setChildGenderOnServer: vi.fn(async (_c: unknown, childServerId: unknown, gender: unknown) => {
    if (h.genderWriteFails) throw new Error('net');
    h.genderWritten.push({ childServerId, gender });
  }),
  setChildBathRhythmOnServer: vi.fn(async (_c: unknown, childServerId: unknown, rhythm: unknown) => {
    if (h.bathRhythmWriteFails) throw new Error('net');
    h.bathRhythmWritten.push({ childServerId, rhythm });
  }),
  pushTreatmentToServer: vi.fn(async (_c: unknown, treatment: unknown) => {
    if (h.treatmentPushFails) throw new Error('net');
    h.treatmentPushed.push(treatment);
    return 555;
  }),
  updateTreatmentOnServer: vi.fn(async (_c: unknown, treatment: unknown) => {
    h.treatmentUpdated.push(treatment);
  }),
  deleteTreatmentFromServer: vi.fn(async (_c: unknown, serverId: unknown) => {
    h.treatmentDeleted.push(serverId);
  }),
  pushChildToServer: vi.fn(async (_c: unknown, child: unknown, change: any) => {
    h.childPushed.push(child);
    h.childPushChange.push(change);
    return { id: 777, slug: SERVER_SLUG, picture: change?.kind === 'set' ? SERVER_PIC : null };
  }),
  updateChildOnServer: vi.fn(async (_c: unknown, child: any, change: any) => {
    h.childUpdated.push(child);
    h.childUpdateChange.push(change);
    const nextSlug = String(child?.first ?? '').toLowerCase() + '-slug';
    // Baby Buddy addresses children BY slug, so a PATCH carrying a stale one 404s
    // rather than falling back to the id, and a rename MOVES the slug. Inert
    // unless a test seeds `childSlugOnServer`.
    const key = String(child?.serverId);
    const currentSlug = h.childSlugOnServer[key];
    if (currentSlug !== undefined) {
      if (child?.slug && child.slug !== currentSlug) throw new Error('404');
      h.childSlugOnServer[key] = nextSlug;
    }
    // The real PATCH response carries the CURRENT slug.
    return { picture: change?.kind === 'set' ? SERVER_PIC : null, slug: nextSlug };
  }),
  // Takes the whole child, not a numeric id: the server DELETE is keyed by slug
  // (see BabybuddyClient.childKey), which only the child carries.
  deleteChildFromServer: vi.fn(async (_c: unknown, child: unknown) => {
    if (h.childDeleteFails) throw new Error('net');
    h.childDeleted.push(child);
  }),
  pushTimerToServer: vi.fn(async (_c: unknown, timer: unknown, childServerId: unknown) => {
    if (h.timerPushFails > 0) {
      h.timerPushFails -= 1;
      throw new Error('net');
    }
    h.timerPushed.push({ timer, childServerId });
    return 555;
  }),
  updateTimerOnServer: vi.fn(async (_c: unknown, timer: unknown) => {
    h.timerUpdated.push(timer);
  }),
  deleteTimerFromServer: vi.fn(async (_c: unknown, serverId: unknown) => {
    h.timerDeleted.push(serverId);
  }),
  loadInsightsHistory: vi.fn(async () => []),
  loadProfileFromServer: vi.fn(async () => {
    if (h.profileFails) throw new Error('500');
    return h.profile;
  }),
  loadTagsFromServer: vi.fn(async () => {
    if (h.tagsFails) throw new Error('500');
    return h.tags;
  }),
  serverHasData: vi.fn(async () => false),
}));

// A pure passthrough (no stamping), so it is a no-op for every test that only
// incidentally triggers `flushUnsynced`: the default seeded child has no
// serverId, so `hasUnsynced` is true almost everywhere. The `adopt` and
// `flushUnsynced` blocks override it to actually stamp serverIds.
vi.mock('@/data/sync', () => ({
  uploadUnsynced: vi.fn(async (state: { children: unknown[]; entries: unknown[]; measurements: unknown[] }) => ({
    children: state.children,
    entries: state.entries,
    measurements: state.measurements,
  })),
  matchServerChild: vi.fn(() => null),
}));

vi.mock('@/data/pendingOps', () => ({
  addPendingOp: vi.fn(async (op: unknown) => {
    h.pendingOps.push(op);
    return h.pendingOps;
  }),
  // Returns a COPY, like the real module. Handing out `h.pendingOps` itself would
  // alias the flush run's snapshot to the live log, so an op appended mid-run would
  // leak INTO the running batch, which the real module can never do.
  loadPendingOps: vi.fn(async () => [...h.pendingOps]),
  savePendingOps: vi.fn(async (ops: unknown[]) => {
    h.pendingOps = ops;
  }),
  // Same first-stringify-match semantics as the real one: drop ONE occurrence by
  // value, keep the rest (including anything appended since the caller last loaded).
  removePendingOp: vi.fn(async (op: unknown) => {
    const key = JSON.stringify(op);
    const idx = h.pendingOps.findIndex((o) => JSON.stringify(o) === key);
    if (idx !== -1) h.pendingOps = h.pendingOps.filter((_, i) => i !== idx);
    return h.pendingOps;
  }),
  clearPendingOps: vi.fn(async () => {
    h.pendingOps = [];
  }),
}));

vi.mock('@/data/pendingPhotos', () => ({
  loadPendingPhotos: vi.fn(async () => h.pendingPhotos),
  setPendingPhoto: vi.fn(async (childId: string, photo: unknown) => {
    const prev = h.pendingPhotos[childId];
    h.pendingPhotos[childId] = photo;
    return prev;
  }),
  clearPendingPhoto: vi.fn(async (childId: string) => {
    const prev = h.pendingPhotos[childId];
    delete h.pendingPhotos[childId];
    return prev;
  }),
  // Compare-and-clear BY VALUE: the record makes a round trip through JSON and can
  // never be the same object the caller consumed.
  clearPendingPhotoIf: vi.fn(async (childId: string, expected: { kind: string; uri?: string }) => {
    const prev = h.pendingPhotos[childId] as { kind: string; uri?: string } | undefined;
    if (!prev || prev.kind !== expected.kind) return undefined;
    if (prev.kind === 'set' && prev.uri !== expected.uri) return undefined;
    delete h.pendingPhotos[childId];
    return prev;
  }),
  clearPendingPhotos: vi.fn(async () => {
    h.pendingPhotos = {};
  }),
}));

// Nothing in the node runner can reach the real native file layer, so what these
// tests pin is the CONTRACT: a deferred save records the durable URI, and a push
// reopens exactly the URI that was recorded.
vi.mock('@/lib/photoFile', () => ({
  reopenPhotoFile: vi.fn((stored: { uri: string; name: string; type: string }) =>
    h.photoFileMissing
      ? undefined
      : {
          uri: stored.uri,
          name: stored.name,
          type: stored.type,
          durable: true,
          nativeFile: { name: stored.name, type: stored.type, bytes: async () => new Uint8Array() },
        },
  ),
  discardPhotoFile: vi.fn(async (uri: string) => {
    h.discardedPhotos.push(uri);
  }),
  sweepPhotoFiles: vi.fn(async (keep: string[]) => {
    h.sweptKeeps.push(keep);
  }),
}));

// Backs the server-switch reset in `adopt`, so it survives an app kill between an
// abandoned `partial` adoption and a later retry or switch.
vi.mock('@/data/adoptTarget', () => ({
  loadAdoptTarget: vi.fn(async () => h.adoptTarget),
  saveAdoptTarget: vi.fn(async (url: string) => {
    h.adoptTarget = url;
  }),
  clearAdoptTarget: vi.fn(async () => {
    h.adoptTarget = null;
  }),
}));

const NOW = 1_700_000_000_000;
const M = 60000;
const flush = () => new Promise((r) => setTimeout(r, 0));

// The shared `beforeEach` seeds child 'c1' with NO serverId on purpose: most of this
// file exercises the not-yet-synced paths, and some tests assert on that unsynced
// default. Tests about ordinary synced-child push/update opt into this constant
// instead of mutating the shared default.
const SYNCED_C1: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' };

beforeEach(() => {
  h.q = [];
  h.timers = [];
  h.servers = [];
  h.pushed = [];
  h.pushedChildServerIds = [];
  h.updated = [];
  h.deleted = [];
  h.measPushed = [];
  h.measUpdated = [];
  h.treatmentPushed = [];
  h.treatmentUpdated = [];
  h.treatmentDeleted = [];
  h.treatmentPushFails = false;
  h.genderWritten = [];
  h.bathRhythmWritten = [];
  h.bathRhythmWriteFails = false;
  h.genderWriteFails = false;
  h.measDeleted = [];
  h.childPushed = [];
  h.childUpdated = [];
  h.childDeleted = [];
  h.childPushChange = [];
  h.childUpdateChange = [];
  h.timerPushed = [];
  h.timerUpdated = [];
  h.timerDeleted = [];
  h.timerPushFails = 0;
  h.entryPushFails = 0;
  // Module state in the store, not store state: a retry armed by one test would
  // otherwise fire in the middle of a later one.
  resetTimerRetryForTests();
  resetQueueRetryForTests();
  h.pendingOps = [];
  h.pendingPhotos = {};
  h.discardedPhotos.length = 0;
  h.sweptKeeps.length = 0;
  h.photoFileMissing = false;
  h.adoptTarget = null;
  h.pushFails = false;
  h.childDeleteFails = false;
  h.childSlugOnServer = {};
  h.profile = { username: 'alex', timezone: 'UTC', language: 'en', dashboardRefreshRate: undefined };
  h.profileFails = false;
  h.tags = [{ name: 'Fussy', color: '#f80' }, { name: 'Sleepy' }];
  h.tagsFails = false;
  h.prefs = {};
  h.milestonePrompts = {};
  h.treatments = [];
  h.bathRhythms = {};
  h.entityOrigin = null;
  // `mockClear` does NOT drain queued `*Once` values: a test that arms one for a fetch
  // that never happens hands it to whichever later test calls `loadFromServer` next,
  // silently shifting every subsequent queued value by one. Reset restores the module
  // mock's own implementation (Vitest 3), so the shared default survives.
  vi.mocked(loadFromServer).mockReset();
  vi.mocked(loadNotesForChild).mockReset();
  vi.mocked(enqueueEntry).mockClear();
  vi.mocked(enqueueEntries).mockClear();
  vi.mocked(loadProfileFromServer).mockClear();
  vi.mocked(loadTagsFromServer).mockClear();
  vi.mocked(savePrefs).mockClear();
  vi.mocked(loadEntities).mockClear();
  vi.mocked(loadEntities).mockResolvedValue(null);
  vi.mocked(saveChildren).mockClear();
  vi.mocked(saveLastFeed).mockClear();
  vi.mocked(clearEntities).mockClear();
  vi.mocked(clearPendingOps).mockClear();
  vi.mocked(loadAdoptTarget).mockClear();
  vi.mocked(saveAdoptTarget).mockClear();
  vi.mocked(clearAdoptTarget).mockClear();
  useAppStore.setState({
    connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
    connected: true,
    offline: false,
    networkOnline: true,
    simulateOffline: false,
    now: NOW,
    selectedChildId: 'c1',
    children: [{ id: 'c1', first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
    entries: [],
    historySinceMs: null,
    historyHasOlder: false,
    historyLoadingOlder: false,
    historyOlderError: false,
    notesVisibleCounts: {},
    notesHasOlder: {},
    notesLoadingOlder: false,
    notesOlderError: false,
    timers: [],
    measurements: [],
    treatments: [],
    lastFeed: {},
    legacyLastFeed: LAST_FEED_DEFAULT,
    sheet: null,
    sheetChildIds: [],
    editingId: null,
    fromTimerId: null,
    measurementSheet: null,
    editingMeasurementId: null,
    milestoneSheet: null,
    treatmentPicker: null,
    treatmentEditor: null,
    answeredMilestonePrompts: {},
    showChildSwitcher: false,
    childSheet: false,
    editingChildId: null,
    adoptSheet: false,
    te: { shape: 'interval', tags: [] },
    queueCount: 0,
    queuedIds: [],
    profile: null,
    profileLoading: false,
    profileError: false,
    profileLoaded: false,
    tags: [],
    tagsLoaded: false,
    tagsLoading: false,
    toast: null,
    savedServers: [],
    bathRhythms: {},
    legacyRhythm: BATH_RHYTHM_DEFAULT,
    napWindowStartMin: 420,
    napWindowEndMin: 1140,
    hiddenActivities: [],
    autoRefreshEnabled: false,
    autoRefreshIntervalSec: 60,
  });
});

const s = () => useAppStore.getState();

/** Branch-level invariant: whenever hydrate/refresh/adopt leaves `children` non-empty,
 *  `selectedChildId` must name one of them. Guards against a server-space id being used
 *  as a local-space fallback instead of resolved through `resolveSelectedChildId`. */
function expectSelectionNamesARealChild(): void {
  const { children, selectedChildId } = useAppStore.getState();
  if (children.length > 0) {
    expect(children.some((c) => c.id === selectedChildId)).toBe(true);
  }
}

describe('openSheet defaults', () => {
  it('feeding: interval, alternates breast side, 18m default', () => {
    s().openSheet('feeding');
    const te = s().te;
    expect(te.shape).toBe('interval');
    expect(te.durationMin).toBe(18);
    expect(te.endAgoMin).toBe(0);
    expect(te.ongoing).toBe(false);
    expect(te.feedType).toBe('breast');
    expect(te.method).toBe('right'); // opposite of lastFeed.method = 'left'
  });
  it('diaper: point shape, wet default', () => {
    s().openSheet('diaper');
    const te = s().te;
    expect(te.shape).toBe('point');
    expect(te.agoMin).toBe(0);
    expect(te.wet).toBe(true);
    expect(te.solid).toBe(false);
    expect(te.color).toBe('yellow');
  });
  it('pumping: amount 90, both, 15m', () => {
    s().openSheet('pumping');
    expect(s().te.amount).toBe(90);
    expect(s().te.method).toBe('both');
    expect(s().te.durationMin).toBe(15);
  });
});

// The feeding draft's seeds are about ONE child: what their last feed was like, and
// which breast comes next. Read unscoped, the sheet opens on a twin's history and
// disagrees with the Home tile that sent you there.
describe('the feeding prefill is scoped to the sheet\'s child', () => {
  const mira: Child = { id: 'c1', first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };
  const feedOnTheLeft = (id: string, childId: string): Entry => ({
    id, childId, type: 'feeding', start: NOW - 60 * M, end: NOW - 40 * M, feedType: 'breast', method: 'left', amount: null, tags: [],
  });

  beforeEach(() => {
    useAppStore.setState({ children: [mira, ivo], selectedChildId: 'c1' });
  });

  it('suggests the start side from THIS child\'s feeds, not a sibling\'s', () => {
    // Only Ivo has fed. Mira has never fed, so hers is the opening default.
    useAppStore.setState({ entries: [feedOnTheLeft('f2', 'c2')] });
    s().openSheet('feeding');
    expect(s().te.startSide).toBe('left');
  });

  it('takes the type and method from THIS child\'s last feed, not a sibling\'s', () => {
    useAppStore.setState({ lastFeed: { c2: { feedType: 'solid', method: 'self' } } });
    s().openSheet('feeding');
    expect(s().te.feedType).toBe('breast');
    expect(s().te.method).toBe('right'); // the default 'left', alternated
  });

  it('inherits the pre-map value for a child with nothing of their own', () => {
    // Derive-on-read migration: until a child gets a real save, the single
    // account-wide value a pre-map build left behind is still their prefill.
    useAppStore.setState({ lastFeed: {}, legacyLastFeed: { feedType: 'formula', method: 'bottle' } });
    s().openSheet('feeding');
    expect(s().te.feedType).toBe('formula');
    expect(s().te.method).toBe('bottle');
  });

  it('a fallback hydrate hands the persist path an EMPTY map, which is what makes the guard load-bearing', async () => {
    // `lastFeed` is a fresh `{}` on a launch that fell back, so the persistence
    // subscription's reference check fires and the key does get written. That the
    // write cannot destroy the fallen-back value is `saveLastFeed`'s empty guard.
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [mira],
      entries: [],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: { feedType: 'formula', method: 'bottle' },
    });
    vi.mocked(saveLastFeed).mockClear(); // only what the hydrate itself writes

    await s().hydrate();
    await flush();

    expect(s().legacyLastFeed).toEqual({ feedType: 'formula', method: 'bottle' });
    expect(vi.mocked(saveLastFeed).mock.calls.map(([v]) => v)).toEqual([{}]);
  });

  it('openTimerEdit seeds from the TIMER\'s child, not the selection', () => {
    // Mira is selected and has fed; the running timer is Ivo's and he never has.
    useAppStore.setState({
      entries: [feedOnTheLeft('f1', 'c1')],
      lastFeed: { c1: { feedType: 'solid', method: 'self' } },
      timers: [{ id: 't9', childId: 'c2', activity: 'feeding', name: 'Feed', start: NOW - 5 * M, saveAs: 'feeding' }],
    });
    s().openTimerEdit('t9');
    expect(s().te.startSide).toBe('left');
    expect(s().te.feedType).toBe('breast');
  });

  it('openTimerEdit borrows nobody\'s history for a timer with no owner', () => {
    // Ownerless timers are not adopted by the selection, so there is no scoped
    // history to read.
    useAppStore.setState({
      entries: [feedOnTheLeft('f1', 'c1')],
      timers: [{ id: 't9', activity: 'feeding', name: 'Feed', start: NOW - 5 * M, saveAs: 'feeding' }],
    });
    s().openTimerEdit('t9');
    expect(s().te.startSide).toBe('left');
  });
});

describe('a feeding defaults to the child\'s latest loaded feed', () => {
  const mira: Child = { id: 'c1', first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };
  const feed = (id: string, childId: string, minAgo: number, feedType: FeedType, method: FeedMethod): Entry => ({
    id, childId, type: 'feeding', start: NOW - minAgo * M, end: NOW - minAgo * M + 10 * M, feedType, method, amount: null, tags: [],
  });
  const picked = () => ({ feedType: s().te.feedType, method: s().te.method });
  const stopped = () => s().entries[0] as Extract<Entry, { type: 'feeding' }>;

  // An old breast feed listed first, a newer formula one, a sibling's newer still, and a
  // cache that disagrees: only the newest feed of the right child gives formula/bottle.
  beforeEach(() => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [mira, ivo],
      selectedChildId: 'c1',
      entries: [feed('old', 'c1', 3000, 'breast', 'left'), feed('new', 'c1', 120, 'formula', 'bottle'), feed('sib', 'c2', 30, 'solid', 'self')],
      lastFeed: { c1: { feedType: 'breast', method: 'left' } },
    });
  });

  it('openSheet reads the newest feed, not array order, a stale cache or a sibling', () => {
    s().openSheet('feeding');
    expect(picked()).toEqual({ feedType: 'formula', method: 'bottle' });
  });

  it('editing an old breast feed leaves the default alone', () => {
    s().openEdit('old');
    s().setTE({ notes: 'fixed' });
    s().save();
    s().openSheet('feeding');
    expect(picked()).toEqual({ feedType: 'formula', method: 'bottle' });
  });

  it('back-dating a breast feed leaves the default alone', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'left' });
    s().setStartedAt(NOW - 620 * M);
    s().setEndedAbs(NOW - 600 * M);
    s().save();
    expect(stopped().feedType).toBe('breast');
    s().openSheet('feeding');
    expect(picked()).toEqual({ feedType: 'formula', method: 'bottle' });
  });

  it('a quick timer stops as the latest feed of the child it was started for', () => {
    s().startQuickTimer();
    const { id } = s().timers[0];
    useAppStore.setState({ selectedChildId: 'c2' });
    s().stopTimer(id);
    expect(stopped()).toMatchObject({ childId: 'c1', feedType: 'formula', method: 'bottle', amount: null, tags: [] });
  });

  it('a stopped timer seeded with breast "both" is tagged with the suggested start side', () => {
    useAppStore.setState({
      entries: [{ ...feed('both', 'c1', 120, 'breast', 'both'), tags: ['left'] }],
    });
    s().startQuickTimer();
    s().stopTimer(s().timers[0].id);
    expect(stopped()).toMatchObject({ feedType: 'breast', method: 'both', tags: ['right'] });
  });

  it('a pumping timer switched to feeding never pairs its pumping side with the seeded type', () => {
    useAppStore.setState({
      timers: [{ id: 't1', childId: 'c1', activity: 'pumping', name: 'Pumping', start: NOW - 5 * M, saveAs: 'pumping', method: 'both' }],
    });
    s().setTimerSaveAs('t1', 'feeding');
    s().openTimerEdit('t1');
    expect(picked()).toEqual({ feedType: 'formula', method: 'bottle' });
    s().stopTimer('t1');
    expect(stopped()).toMatchObject({ feedType: 'formula', method: 'bottle' });
  });
});

describe('a feeding pre-selects the previous amount', () => {
  const mira: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', serverId: 502, first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };
  const feed = (id: string, childId: string, minAgo: number, feedType: FeedType, method: FeedMethod, amount: number | null): Entry => ({
    id, childId, type: 'feeding', start: NOW - minAgo * M, end: NOW - minAgo * M + 10 * M, feedType, method, amount, tags: [],
  });
  const saved = () => s().entries[0] as Extract<Entry, { type: 'feeding' }>;
  const draft = () => ({ amount: s().te.amount, edited: !!s().te.amountEdited });

  // Mira: 120 from the bottle, 60 of solids. Ivo: a newer 150 bottle and no solids.
  beforeEach(() => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [mira, ivo],
      selectedChildId: 'c1',
      entries: [
        feed('solid', 'c1', 300, 'solid', 'self', 60),
        feed('bottle', 'c1', 120, 'formula', 'bottle', 120),
        feed('sib', 'c2', 30, 'formula', 'bottle', 150),
      ],
    });
  });

  it('openSheet seeds the child\'s own last amount, and a fresh draft forgets an old hand edit', () => {
    s().openSheet('feeding');
    s().adjustAmount(1);
    expect(draft()).toEqual({ amount: 130, edited: true });
    s().openSheet('feeding');
    expect(draft()).toEqual({ amount: 120, edited: false });
    s().save();
    expect(saved().amount).toBe(120);
  });

  it('a kind switch seeds the new kind, even over a hand edit; a switch within a kind keeps the amount', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'solid', method: 'self' });
    expect(draft()).toEqual({ amount: 60, edited: false });
    s().setTE({ amount: 75 });
    s().setTE({ method: 'parent' });
    expect(draft()).toEqual({ amount: 75, edited: true });
    s().setTE({ feedType: 'formula', method: 'bottle' });
    expect(draft()).toEqual({ amount: 120, edited: false });
    s().setTE({ feedType: 'breast', method: 'left' });
    expect(s().te.amount).toBeUndefined();
  });

  it('a re-aim swaps an untouched amount when nothing else differs, and keeps a hand-edited one', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'formula', method: 'bottle', startSide: 'left' });
    s().setSheetChildren(['c2']);
    expect(s().te.amount).toBe(150);
    s().adjustAmount(-1);
    s().setSheetChildren(['c1']);
    expect(s().te.amount).toBe(140);
  });

  it('logging for both shares the first child\'s amount, across a kind switch too', () => {
    s().openSheet('feeding');
    s().toggleSheetChild('c2');
    expect(s().te.amount).toBe(120);
    s().setTE({ feedType: 'solid', method: 'self' });
    expect(s().te.amount).toBe(60);
  });

  it('editing an entry never pre-fills', () => {
    useAppStore.setState({ entries: [...s().entries, feed('blank', 'c1', 60, 'formula', 'bottle', null)] });
    s().openEdit('blank');
    expect(s().te.amount).toBeUndefined();
    s().setTE({ feedType: 'solid', method: 'self' });
    expect(s().te.amount).toBeUndefined();
  });

  it('a measured 0 is saved as no amount, except on an existing entry', () => {
    s().openSheet('feeding');
    s().setTE({ amount: 0 });
    s().save();
    expect(saved().amount).toBeNull();

    s().openSheet('feeding');
    s().setTE({ amount: 0 });
    s().setOngoing();
    s().save();
    expect(s().timers[0].amount).toBeUndefined();

    useAppStore.setState({ timers: [{ ...s().timers[0], amount: 0 }] });
    s().stopTimer(s().timers[0].id);
    expect(saved().amount).toBeNull();

    s().openEdit('bottle');
    s().setTE({ amount: 0 });
    s().save();
    expect(s().entries.find((e) => e.id === 'bottle')).toMatchObject({ amount: 0 });
  });

  it('a timer edit seeds from the timer\'s own child, and an amount cleared there stays cleared', () => {
    const timer = (id: string, over: Partial<Timer>): Timer => ({
      id, activity: 'feeding', name: 'Feeding', start: NOW - 5 * M, saveAs: 'feeding', feedType: 'formula', method: 'bottle', ...over,
    });
    useAppStore.setState({
      timers: [timer('bare', { childId: 'c2', feedType: undefined, method: undefined }), timer('own', { childId: 'c2', amount: 80 }), timer('stray', {})],
    });
    s().openTimerEdit('own');
    expect(s().te.amount).toBe(80);
    s().openTimerEdit('stray');
    expect(s().te.amount).toBeUndefined();
    s().setTE({ feedType: 'solid', method: 'self' });
    expect(s().te.amount).toBeUndefined(); // not the selected child's 60
    s().openTimerEdit('bare');
    expect(draft()).toEqual({ amount: 150, edited: false });
    s().saveTimerDetails();
    expect(s().timers[0].amount).toBe(150);
    s().openTimerEdit('bare');
    s().setTE({ amount: 0 });
    s().saveTimerDetails();
    s().openTimerEdit('bare');
    s().saveTimerDetails();
    expect(s().timers[0].amount).toBeUndefined();
  });

  it('a quick timer carries what it will save, through the server name and back', () => {
    s().startQuickTimer();
    const tm = s().timers[0];
    const details = { feedType: 'formula', method: 'bottle', startSide: 'left', amount: 120 };
    expect(tm).toMatchObject(details);
    expect(serverTimerToTimer({ id: 9, name: encodeTimerName(tm), start: tm.start }, 'c1')).toMatchObject(details);
    // A feed logged meanwhile does not change what the card already shows.
    useAppStore.setState({ entries: [feed('later', 'c1', 1, 'formula', 'bottle', 200), ...s().entries] });
    s().stopTimer(tm.id);
    expect(saved()).toMatchObject({ feedType: 'formula', method: 'bottle', amount: 120 });
  });

  it('changing what a timer saves as drops the old activity\'s details, and feeding seeds its own', async () => {
    const timer: Timer = {
      id: 't1', serverId: 77, childId: 'c2', activity: 'feeding', name: 'Feeding', start: NOW - 5 * M,
      saveAs: 'feeding', feedType: 'solid', method: 'self', startSide: 'left', amount: 45,
    };
    useAppStore.setState({ connection: { mode: 'server', serverUrl: 'http://x', token: 't' }, offline: false, timers: [timer] });
    s().setTimerSaveAs('t1', 'feeding');
    expect(s().timers[0]).toEqual(timer);
    s().setTimerSaveAs('t1', 'pumping');
    s().setTimerSaveAs('t1', 'feeding');
    await flush();
    expect((h.timerUpdated as Timer[]).map(encodeTimerName)).toEqual([
      'Pumping · v1',
      'Feeding · v1 · ft:formula · m:bottle · s:left · amt:150',
    ]);
  });
});

describe('adjustAmount (stepper presses step in the user units)', () => {
  // The units preference is not part of the shared beforeEach reset, so put it
  // back or an imperial case would leak into every test after it.
  afterEach(() => useAppStore.setState({ unitSystem: 'metric' }));

  it('metric: a press moves the stored amount by 10 ml', () => {
    useAppStore.setState({ unitSystem: 'metric' });
    s().openSheet('pumping');
    expect(s().te.amount).toBe(90); // the 90 ml seed already sits on the 10 ml grid
    s().adjustAmount(1);
    expect(s().te.amount).toBe(100);
    s().adjustAmount(-1);
    expect(s().te.amount).toBe(90);
  });

  it('imperial: a press moves the stored number by half a fl oz, unconverted', () => {
    useAppStore.setState({ unitSystem: 'imperial' });
    s().openSheet('pumping');
    expect(s().te.amount).toBe(3); // the seed, in fl oz
    s().adjustAmount(1);
    expect(s().te.amount).toBe(3.5);
    s().adjustAmount(1);
    expect(s().te.amount).toBe(4); // what is saved and synced: 4, not 118.294
  });

  it('clamps at zero rather than going negative', () => {
    useAppStore.setState({ unitSystem: 'imperial' });
    s().openSheet('pumping');
    for (let i = 0; i < 10; i++) s().adjustAmount(-1);
    expect(s().te.amount).toBe(0);
  });

  it('solid feeding: steps by 10 g (metric) and 0.5 oz (imperial)', () => {
    useAppStore.setState({ unitSystem: 'metric' });
    s().openSheet('feeding');
    s().setTE({ feedType: 'solid', method: 'parent' });
    s().adjustAmount(1);
    expect(s().te.amount).toBe(10);
    s().setTE({ amount: 45 });
    s().adjustAmount(1);
    expect(s().te.amount).toBe(50);
    s().adjustAmount(-1);
    expect(s().te.amount).toBe(40);

    useAppStore.setState({ unitSystem: 'imperial' });
    s().openSheet('feeding');
    s().setTE({ feedType: 'solid', method: 'self' });
    s().adjustAmount(1);
    expect(s().te.amount).toBe(0.5);
    s().adjustAmount(1);
    expect(s().te.amount).toBe(1);
    s().adjustAmount(-1);
    expect(s().te.amount).toBe(0.5);
  });
});

describe('adjustTemperature (stepper presses move by a tenth of a degree)', () => {
  afterEach(() => useAppStore.setState({ unitSystem: 'metric' }));

  it('metric: a press moves the stored reading by 0.1 °C', () => {
    useAppStore.setState({ unitSystem: 'metric' });
    s().openSheet('temperature');
    expect(s().te.temperature).toBe(37); // the default already sits on the 0.1 grid
    s().adjustTemperature(1);
    expect(s().te.temperature).toBe(37.1);
    s().adjustTemperature(-1);
    s().adjustTemperature(-1);
    expect(s().te.temperature).toBe(36.9);
  });

  it('imperial: a press moves the stored number by 0.1 °F, unconverted', () => {
    useAppStore.setState({ unitSystem: 'imperial' });
    s().openSheet('temperature');
    expect(s().te.temperature).toBe(98.6);
    s().adjustTemperature(1);
    expect(s().te.temperature).toBe(98.7);
    s().adjustTemperature(-1);
    expect(s().te.temperature).toBe(98.6);
  });
});

describe('new sheets seed amounts in the user units', () => {
  afterEach(() => useAppStore.setState({ unitSystem: 'metric' }));

  it.each([
    ['metric', 90, 37],
    ['imperial', 3, 98.6],
  ] as const)('%s: pumping starts on %d, temperature on %d', (system, pump, temp) => {
    useAppStore.setState({ unitSystem: system });
    s().openSheet('pumping');
    expect(s().te.amount).toBe(pump);
    s().openSheet('temperature');
    expect(s().te.temperature).toBe(temp);
  });
});

// Opening a sheet once rounded the draft amount onto the stepper grid, so a stored 4
// came back as 0 and a stored 137 as 140, and saving the edit wrote that to the server.
describe('opening a sheet keeps the stored amount exactly', () => {
  afterEach(() => useAppStore.setState({ unitSystem: 'metric' }));

  const bottleFeed = (id: string, amount: number): Entry => ({
    id,
    serverId: 1,
    childId: 'c1',
    type: 'feeding',
    start: NOW - 30 * M,
    end: NOW - 10 * M,
    feedType: 'formula',
    method: 'bottle',
    amount,
    tags: [],
  });

  it.each(['metric', 'imperial'] as const)('%s: openEdit keeps a bottle amount below one step', (system) => {
    useAppStore.setState({ unitSystem: system, entries: [bottleFeed('f1', 4)] });
    s().openEdit('f1');
    expect(s().te.amount).toBe(4);
  });

  it.each(['metric', 'imperial'] as const)('%s: openEdit keeps a bottle amount between steps', (system) => {
    useAppStore.setState({ unitSystem: system, entries: [bottleFeed('f1', 137)] });
    s().openEdit('f1');
    expect(s().te.amount).toBe(137);
  });

  it.each(['metric', 'imperial'] as const)(
    '%s: saving an edit that leaves the amount alone sends the stored amount back',
    async (system) => {
      for (const amount of [4, 137]) {
        h.updated = [];
        useAppStore.setState({ unitSystem: system, children: [SYNCED_C1], entries: [bottleFeed('f1', amount)] });
        s().openEdit('f1');
        s().setTE({ notes: 'fixed the time' });
        s().save();
        await flush();
        expect(h.updated).toHaveLength(1);
        expect((h.updated[0] as Extract<Entry, { type: 'feeding' }>).amount).toBe(amount);
      }
    },
  );

  it('openTimerEdit keeps the amount of a running timer', () => {
    useAppStore.setState({
      unitSystem: 'imperial',
      timers: [
        {
          id: 't1',
          childId: 'c1',
          activity: 'pumping',
          name: 'Pumping',
          saveAs: 'pumping',
          start: NOW - 10 * M,
          amount: 95,
          method: 'both',
        },
      ],
    });
    s().openTimerEdit('t1');
    expect(s().te.amount).toBe(95);
  });

  it('switching units leaves the draft of an open sheet alone', () => {
    useAppStore.setState({ unitSystem: 'metric', entries: [bottleFeed('f1', 137)] });
    s().openEdit('f1');
    s().toggleUnitSystem();
    expect(s().te.amount).toBe(137);
    s().toggleUnitSystem();
    expect(s().te.amount).toBe(137);
  });
});

describe('bath tracking', () => {
  it('setWash selects the wash size', () => {
    s().openSheet('bath');
    s().setWash('full');
    expect(s().te.wash).toBe('full');
    s().setWash('quick');
    expect(s().te.wash).toBe('quick');
  });
  it('save builds a point bath entry and pushes it (to the notes endpoint)', async () => {
    useAppStore.setState({ children: [SYNCED_C1] });
    s().openSheet('bath');
    s().setWash('full');
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'bath' }>;
    expect(e.type).toBe('bath');
    expect(e.time).toBe(NOW);
    expect(e.wash).toBe('full');
    expect(e.childId).toBe('c1');
    expect(s().sheet).toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(1);
    expect((h.pushed[0] as Extract<Entry, { type: 'bath' }>).type).toBe('bath');
  });
});

describe('temperature tracking', () => {
  it('openSheet: point shape, seeds a default reading', () => {
    s().openSheet('temperature');
    const te = s().te;
    expect(te.shape).toBe('point');
    expect(te.agoMin).toBe(0);
    expect(te.temperature).toBe(37.0);
  });

  it('save builds a point temperature entry (value + trimmed notes) and pushes it', async () => {
    useAppStore.setState({ children: [SYNCED_C1] });
    s().openSheet('temperature');
    s().setTE({ temperature: 38.2, notes: '  slight fever  ' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'temperature' }>;
    expect(e.type).toBe('temperature');
    expect(e.time).toBe(NOW);
    expect(e.value).toBe(38.2);
    expect(e.notes).toBe('slight fever');
    expect(e.childId).toBe('c1');
    expect(s().sheet).toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(1);
    expect((h.pushed[0] as Extract<Entry, { type: 'temperature' }>).type).toBe('temperature');
  });

  it('save falls back to the default reading when none was entered', () => {
    s().openSheet('temperature');
    s().setTE({ temperature: undefined });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'temperature' }>;
    expect(e.value).toBe(37.0);
  });

  it('openEdit prefills value + notes and treats it as a point event', () => {
    useAppStore.setState({
      entries: [
        { id: 'temperature-1', serverId: 5, childId: 'c1', type: 'temperature', time: NOW - 20 * M, value: 37.8, notes: 'after nap', tags: [] },
      ],
    });
    s().openEdit('temperature-1');
    expect(s().te.shape).toBe('point');
    expect(s().te.temperature).toBe(37.8);
    expect(s().te.notes).toBe('after nap');
    expect(s().te.agoMin).toBe(20);
  });
});

describe('medication tracking', () => {
  it('openSheet: point shape, blank name', () => {
    s().openSheet('medication');
    const te = s().te;
    expect(te.shape).toBe('point');
    expect(te.agoMin).toBe(0);
    expect(te.medName).toBe('');
  });

  it('save builds a point medication entry (name + amount + unit + trimmed notes) and pushes it', async () => {
    useAppStore.setState({ children: [SYNCED_C1] });
    s().openSheet('medication');
    s().setTE({ medName: '  Paracetamol  ', medDosage: 2.5, medUnit: 'mL', notes: '  for the fever  ' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'medication' }>;
    expect(e.type).toBe('medication');
    expect(e.time).toBe(NOW);
    expect(e.name).toBe('Paracetamol');
    expect(e.dosage).toBe(2.5);
    expect(e.dosageUnit).toBe('mL');
    expect(e.notes).toBe('for the fever');
    expect(e.childId).toBe('c1');
    expect(s().sheet).toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(1);
    expect((h.pushed[0] as Extract<Entry, { type: 'medication' }>).type).toBe('medication');
  });

  it('save is a no-op when the name is blank, even with an amount entered', () => {
    s().openSheet('medication');
    s().setTE({ medName: '   ', medDosage: 5, medUnit: 'mL' });
    s().save();
    expect(s().entries).toHaveLength(0);
    expect(s().sheet).not.toBeNull(); // sheet stays open like a blank note
  });

  it('openEdit prefills name/amount/unit/notes and treats it as a point event', () => {
    useAppStore.setState({
      entries: [
        { id: 'medication-1', serverId: 5, childId: 'c1', type: 'medication', time: NOW - 20 * M, name: 'Ibuprofen', dosage: 5, dosageUnit: 'mL', notes: 'evening', tags: [] },
      ],
    });
    s().openEdit('medication-1');
    expect(s().te.shape).toBe('point');
    expect(s().te.medName).toBe('Ibuprofen');
    expect(s().te.medDosage).toBe(5);
    expect(s().te.medUnit).toBe('mL');
    expect(s().te.notes).toBe('evening');
    expect(s().te.agoMin).toBe(20);
  });
});

describe('treatments (medication regimens)', () => {
  const DAY = 86400000;
  const treatment = (over: Partial<Treatment> = {}): Treatment => ({
    id: 'treatment-1',
    childId: 'c1',
    name: 'Paracetamol',
    scheduleMode: 'everyHours',
    everyHours: 6,
    dosage: 2.5,
    dosageUnit: 'mL',
    fromDate: NOW - 5 * DAY,
    toDate: undefined,
    active: true,
    ...over,
  });

  it('addTreatment prepends, updateTreatment replaces by id, deleteTreatment removes', () => {
    s().addTreatment(treatment());
    s().addTreatment(treatment({ id: 'treatment-2', name: 'Vitamin D' }));
    expect(s().treatments.map((c) => c.id)).toEqual(['treatment-2', 'treatment-1']);

    s().updateTreatment(treatment({ id: 'treatment-1', name: 'Ibuprofen' }));
    expect(s().treatments.find((c) => c.id === 'treatment-1')?.name).toBe('Ibuprofen');

    s().deleteTreatment('treatment-2');
    expect(s().treatments.map((c) => c.id)).toEqual(['treatment-1']);
  });

  it('mutating treatments persists them via the subscribe', async () => {
    s().addTreatment(treatment());
    await flush();
    expect((h.treatments as { id: string }[]).map((c) => c.id)).toEqual(['treatment-1']);
  });

  it('makes no server call in local mode', async () => {
    useAppStore.setState({ connection: { mode: 'local' }, children: [SYNCED_C1] });
    s().addTreatment(treatment());
    s().updateTreatment(treatment({ name: 'Ibuprofen' }));
    s().deleteTreatment('treatment-1');
    await flush();
    expect(h.treatmentPushed).toHaveLength(0);
    expect(h.treatmentUpdated).toHaveLength(0);
    expect(h.treatmentDeleted).toHaveLength(0);
  });

  describe('server mirror', () => {
    beforeEach(() => {
      useAppStore.setState({
        connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
        children: [SYNCED_C1],
        offline: false,
      });
    });

    it('addTreatment pushes the treatment and stamps the returned serverId', async () => {
      s().addTreatment(treatment());
      await flush();
      expect((h.treatmentPushed[0] as Treatment).id).toBe('treatment-1');
      expect(s().treatments[0].serverId).toBe(555);
    });

    it('addTreatment leaves the treatment unstamped when the push fails, for flushUnsynced to retry', async () => {
      h.treatmentPushFails = true;
      s().addTreatment(treatment());
      await flush();
      expect(s().treatments[0].serverId).toBeUndefined();
      // The local write still stands: offline-first never rolls back on a failed mirror.
      expect(s().treatments).toHaveLength(1);
    });

    it('addTreatment does not push when the child has no server id yet', async () => {
      useAppStore.setState({ children: [{ ...SYNCED_C1, serverId: undefined }] });
      s().addTreatment(treatment());
      await flush();
      expect(h.treatmentPushed).toHaveLength(0);
      expect(s().treatments[0].serverId).toBeUndefined();
    });

    it('updateTreatment PATCHes an already-synced treatment', async () => {
      useAppStore.setState({ treatments: [treatment({ serverId: 88 })] });
      s().updateTreatment(treatment({ serverId: 88, name: 'Ibuprofen' }));
      await flush();
      expect((h.treatmentUpdated[0] as Treatment).name).toBe('Ibuprofen');
    });

    it('updateTreatment makes no call for a treatment that never reached the server', async () => {
      useAppStore.setState({ treatments: [treatment()] });
      s().updateTreatment(treatment({ name: 'Ibuprofen' }));
      await flush();
      expect(h.treatmentUpdated).toHaveLength(0);
    });

    it('deleteTreatment DELETEs the backing note', async () => {
      useAppStore.setState({ treatments: [treatment({ serverId: 88 })] });
      s().deleteTreatment('treatment-1');
      await flush();
      expect(h.treatmentDeleted).toEqual([88]);
    });

    it('deleteTreatment makes no call for a treatment that never reached the server', async () => {
      useAppStore.setState({ treatments: [treatment()] });
      s().deleteTreatment('treatment-1');
      await flush();
      expect(h.treatmentDeleted).toHaveLength(0);
    });

    it('queues an offline edit / delete of a synced treatment as a pending op', async () => {
      useAppStore.setState({ treatments: [treatment({ serverId: 88 })], offline: true });
      s().updateTreatment(treatment({ serverId: 88, name: 'Ibuprofen' }));
      await flush();
      expect(h.pendingOps).toContainEqual({ op: 'update', entity: 'treatment', payload: expect.objectContaining({ name: 'Ibuprofen' }) });
      expect(h.treatmentUpdated).toHaveLength(0);

      s().deleteTreatment('treatment-1');
      await flush();
      expect(h.pendingOps).toContainEqual({ op: 'delete', entity: 'treatment', serverId: 88 });
      expect(h.treatmentDeleted).toHaveLength(0);
    });

    it('records NO pending op for a treatment created offline (its create is still pending)', async () => {
      useAppStore.setState({ offline: true });
      s().addTreatment(treatment());
      await flush();
      expect(h.pendingOps).toHaveLength(0);
      expect(h.treatmentPushed).toHaveLength(0);
    });
  });

  it('deleteTreatment closes the editor when it is open on that treatment', () => {
    useAppStore.setState({ treatments: [treatment()], treatmentEditor: { editingId: 'treatment-1', openedAt: 0 } });
    s().deleteTreatment('treatment-1');
    expect(s().treatmentEditor).toBeNull();
  });

  it('openMedicationLog opens the manual form directly when there are no active treatments today', () => {
    useAppStore.setState({ treatments: [] });
    s().openMedicationLog();
    expect(s().treatmentPicker).toBeNull();
    expect(s().sheet).toEqual({ type: 'medication' });
  });

  it('openMedicationLog opens the picker when the child has an active treatment covering today', () => {
    useAppStore.setState({ treatments: [treatment()] });
    s().openMedicationLog();
    expect(s().treatmentPicker).toEqual({ open: true });
    expect(s().sheet).toBeNull();
  });

  it('openMedicationLog ignores a paused treatment and a sibling\'s treatment (per-child, active-only)', () => {
    useAppStore.setState({
      treatments: [treatment({ id: 'paused', active: false }), treatment({ id: 'sibling', childId: 'c2' })],
    });
    s().openMedicationLog();
    expect(s().treatmentPicker).toBeNull();
    expect(s().sheet).toEqual({ type: 'medication' });
  });

  it('openMedicationLog ignores a treatment whose range ended before today', () => {
    useAppStore.setState({ treatments: [treatment({ toDate: NOW - 2 * DAY })] });
    s().openMedicationLog();
    expect(s().treatmentPicker).toBeNull();
    expect(s().sheet).toEqual({ type: 'medication' });
  });

  it('logMedicationFromTreatment from an interval treatment seeds the draft and opens the confirm sheet (nothing committed yet)', () => {
    useAppStore.setState({ treatments: [treatment()], treatmentPicker: { open: true } });
    s().logMedicationFromTreatment('treatment-1');
    expect(s().sheet).toEqual({ type: 'medication', confirm: true });
    expect(s().treatmentPicker).toBeNull();
    expect(s().te.shape).toBe('point');
    expect(s().te.medName).toBe('Paracetamol');
    expect(s().te.medDosage).toBe(2.5);
    expect(s().te.medUnit).toBe('mL');
    expect(s().te.medNextDoseIntervalSec).toBe(6 * 3600); // everyHours * 3600
    expect(s().entries).toEqual([]);
  });

  it('logMedicationFromTreatment from a times-of-day treatment seeds no next-dose interval', () => {
    useAppStore.setState({
      treatments: [treatment({ scheduleMode: 'timesOfDay', timesOfDay: ['morning', 'evening'], everyHours: undefined })],
    });
    s().logMedicationFromTreatment('treatment-1');
    expect(s().te.medName).toBe('Paracetamol');
    expect(s().te.medNextDoseIntervalSec).toBeUndefined();
  });

  it('logMedicationFromTreatment from a sporadic treatment past its cooldown seeds no warning', () => {
    useAppStore.setState({
      treatments: [treatment({ scheduleMode: 'sporadic', everyHours: 6 })],
      entries: [{ id: 'm1', childId: 'c1', type: 'medication', time: NOW - 7 * 3600000, name: 'Paracetamol', tags: [] }],
    });
    s().logMedicationFromTreatment('treatment-1');
    expect(s().te.medNextDoseIntervalSec).toBeUndefined(); // sporadic never stamps a next-dose interval
    expect(s().te.medCooldownWarning).toBeUndefined();
  });

  it('logMedicationFromTreatment from a sporadic treatment still in cooldown seeds a warning', () => {
    useAppStore.setState({
      treatments: [treatment({ scheduleMode: 'sporadic', everyHours: 6 })],
      entries: [{ id: 'm1', childId: 'c1', type: 'medication', time: NOW - 2 * 3600000, name: 'Paracetamol', tags: [] }],
    });
    s().logMedicationFromTreatment('treatment-1');
    expect(s().te.medCooldownWarning).toBe('Can give again in 4h');
  });

  it('logMedicationFromTreatment ignores a sibling\'s dose when computing the cooldown', () => {
    useAppStore.setState({
      treatments: [treatment({ scheduleMode: 'sporadic', everyHours: 6 })],
      entries: [{ id: 'm1', childId: 'c2', type: 'medication', time: NOW - 2 * 3600000, name: 'Paracetamol', tags: [] }],
    });
    s().logMedicationFromTreatment('treatment-1');
    expect(s().te.medCooldownWarning).toBeUndefined();
  });

  it('saving from the confirm sheet writes a dose carrying nextDoseIntervalSec', () => {
    useAppStore.setState({ treatments: [treatment({ everyHours: 8 })] });
    s().logMedicationFromTreatment('treatment-1');
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'medication' }>;
    expect(e.type).toBe('medication');
    expect(e.childId).toBe('c1');
    expect(e.time).toBe(NOW); // point draft, agoMin 0
    expect(e.name).toBe('Paracetamol');
    expect(e.dosage).toBe(2.5);
    expect(e.dosageUnit).toBe('mL');
    expect(e.nextDoseIntervalSec).toBe(8 * 3600);
  });

  it('expandMedicationLog drops the confirm flag but keeps the seeded draft', () => {
    useAppStore.setState({ treatments: [treatment()], treatmentPicker: { open: true } });
    s().logMedicationFromTreatment('treatment-1');
    const seeded = s().te;
    s().expandMedicationLog();
    expect(s().sheet).toEqual({ type: 'medication' });
    expect(s().te).toBe(seeded); // same draft reference, untouched
  });

  it('survive disconnect (user data, unlike the synced entity store)', () => {
    useAppStore.setState({ treatments: [treatment()] });
    s().disconnect();
    expect(s().treatments.map((c) => c.id)).toEqual(['treatment-1']);
  });
});

describe('general notes', () => {
  it('openSheet: point shape, empty note body', () => {
    s().openSheet('note');
    const te = s().te;
    expect(te.shape).toBe('point');
    expect(te.agoMin).toBe(0);
    expect(te.noteText).toBe('');
  });

  it('save builds a point note entry (trimmed body) and pushes it', async () => {
    useAppStore.setState({ children: [SYNCED_C1] });
    s().openSheet('note');
    s().setTE({ noteText: '  remember the follow-up  ' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'note' }>;
    expect(e.type).toBe('note');
    expect(e.time).toBe(NOW);
    expect(e.text).toBe('remember the follow-up');
    expect(e.childId).toBe('c1');
    expect(s().sheet).toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(1);
    expect((h.pushed[0] as Extract<Entry, { type: 'note' }>).type).toBe('note');
  });

  it('refuses to save a blank note (whitespace only): no entry, sheet stays open', async () => {
    s().openSheet('note');
    s().setTE({ noteText: '   ' });
    s().save();
    expect(s().entries).toHaveLength(0);
    expect(s().sheet).not.toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(0);
  });

  it('openEdit prefills the note body + tags and treats it as a point event', () => {
    useAppStore.setState({
      entries: [
        { id: 'note-1', serverId: 5, childId: 'c1', type: 'note', time: NOW - 20 * M, text: 'first giggle', tags: ['Milestone'] },
      ],
    });
    s().openEdit('note-1');
    expect(s().te.shape).toBe('point');
    expect(s().te.noteText).toBe('first giggle');
    expect(s().te.tags).toEqual(['Milestone']);
    expect(s().te.agoMin).toBe(20);
    // a note has no secondary per-entry `notes` annotation
    expect(s().te.notes).toBeUndefined();
  });

  it('a note lives in the shared entries array, so delete/undo work like any entry', () => {
    useAppStore.setState({
      entries: [{ id: 'note-2', serverId: 7, childId: 'c1', type: 'note', time: NOW, text: 'x', tags: [] }],
    });
    s().deleteEntry('note-2');
    expect(s().entries).toHaveLength(0);
    s().undoDelete();
    expect(s().entries[0].id).toBe('note-2');
  });

  it('notes are excluded from the activity timeline while activities are kept', () => {
    // The History/rail views group `entries.filter(e => e.type !== 'note')`.
    useAppStore.setState({
      entries: [
        { id: 'note-3', childId: 'c1', type: 'note', time: NOW, text: 'note body', tags: [] },
        { id: 'diaper-1', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] },
      ],
    });
    const activityEntries = s().entries.filter((e) => e.type !== 'note');
    expect(activityEntries.map((e) => e.type)).toEqual(['diaper']);
    const noteEntries = s().entries.filter((e) => e.type === 'note');
    expect(noteEntries.map((e) => e.id)).toEqual(['note-3']);
  });
});

describe('save', () => {
  it('feeding builds a correct entry and pushes online', async () => {
    useAppStore.setState({ children: [SYNCED_C1] });
    s().openSheet('feeding');
    s().setLasted(20);
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.type).toBe('feeding');
    expect(e.end).toBe(NOW);
    expect(e.start).toBe(NOW - 20 * M);
    expect(e.feedType).toBe('breast');
    expect(e.method).toBe('right');
    expect(e.amount).toBeNull(); // breast + not bottle => null
    expect(s().lastFeed).toEqual({ c1: { feedType: 'breast', method: 'right' } });
    expect(s().sheet).toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(1);
  });

  it('diaper builds a point entry', () => {
    s().openSheet('diaper');
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'diaper' }>;
    expect(e.type).toBe('diaper');
    expect(e.time).toBe(NOW);
    expect(e.wet).toBe(true);
    expect(e.solid).toBe(false);
    expect(e.color).toBeNull();
  });

  it('live interval creates a timer, not an entry', () => {
    s().openSheet('sleep');
    s().setOngoing();
    s().save();
    expect(s().timers).toHaveLength(1);
    expect(s().entries).toHaveLength(0);
    expect(s().timers[0].saveAs).toBe('sleep');
  });

  it('a live interval carries the draft\'s details onto the timer', () => {
    // Everything typed into the sheet before "Still feeding" must survive: a timer
    // created bare silently drops a just-typed note.
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'both', startSide: 'right', amount: 3, notes: '  dozy  ' });
    s().toggleTag('Fussy');
    s().setOngoing();
    s().save();
    const tm = s().timers[0];
    expect(tm.feedType).toBe('breast');
    expect(tm.method).toBe('both');
    expect(tm.startSide).toBe('right');
    expect(tm.amount).toBe(3);
    expect(tm.notes).toBe('dozy'); // trimmed, like an entry's notes
    expect(tm.tags).toEqual(['Fussy']);
    expect(tm.childId).toBe('c1');
  });

  it('a live sleep interval carries the nap flag', () => {
    s().openSheet('sleep');
    s().setTE({ nap: false });
    s().setOngoing();
    s().save();
    expect(s().timers[0].nap).toBe(false);
  });

  it('offline save enqueues instead of pushing', async () => {
    useAppStore.setState({ offline: true });
    s().openSheet('feeding');
    s().save();
    await flush();
    expect(h.q).toHaveLength(1);
    expect(s().queueCount).toBe(1);
    // The ids mirror too, so History can mark the row as waiting to upload.
    expect(s().queuedIds).toEqual([(h.q[0] as Entry).id]);
    expect(h.pushed).toHaveLength(0);
  });

  it('an entry whose child has no serverId is queued, not pushed', async () => {
    useAppStore.setState({
      children: [{ id: 'localA', first: 'Ada', last: '', birth: NOW - 30 * 86400000, color: '#E8A87C' }],
      entries: [],
      selectedChildId: 'localA',
      offline: false,
    });

    s().openSheet('note');
    s().setTE({ noteText: 'hi' });
    s().save();
    await flush();

    // No serverId on the child means nothing sensible to push the entry to yet, so it
    // goes to the reconnect queue like an offline save.
    expect(h.pushed).toHaveLength(0);
    expect(h.q).toHaveLength(1);
    expect(s().queueCount).toBe(1);
  });
});

// The Android background reminder worker needs the PULL half of refresh() so the
// reminder set is computed against fresh server data, but it must never take the PUSH
// half: its headless context is torn down the moment its task resolves, and flushQueue
// drops an entry from the durable queue only AFTER the server has accepted it. A
// teardown between those two steps re-pushes the entry on the next wake, duplicating it
// on the server — unattended, every time the gate opens.
describe('refresh({ push: false })', () => {
  const conn = { mode: 'server', serverUrl: 'http://x', token: 't' } as const;
  const queued: Entry = {
    id: 'x', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [],
  };

  function arrangeQueued() {
    useAppStore.setState({ connection: conn, offline: false, children: [SYNCED_C1], queueCount: 1, queuedIds: ['x'] });
    h.q = [queued];
  }

  it('pulls server state without pushing the queue', async () => {
    arrangeQueued();
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      children: [SYNCED_C1], entries: [], measurements: [], treatments: [],
      selectedChildId: 'c1', lastFeed: {}, timers: [],
    });

    await s().refresh({ push: false });
    await flush();

    // The pull landed...
    expect(vi.mocked(loadFromServer)).toHaveBeenCalled();
    expect(s().offline).toBe(false);
    // ...and the queue is untouched, still durable for the foreground to flush.
    expect(h.pushed).toHaveLength(0);
    expect(h.q).toHaveLength(1);
    expect(s().queueCount).toBe(1);
  });

  it('still pushes on the default call, so the foreground is unchanged', async () => {
    arrangeQueued();
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      children: [SYNCED_C1], entries: [], measurements: [], treatments: [],
      selectedChildId: 'c1', lastFeed: {}, timers: [],
    });

    await s().refresh();
    await flush();

    expect(h.pushed).toHaveLength(1);
    expect(h.q).toHaveLength(0);
  });
});

describe('loading older History days', () => {
  it('advances by complete calendar days and keeps that range on refresh', async () => {
    const since = NOW;
    const older = olderHistorySince(since);
    const oldEntry: Entry = {
      id: 'old-diaper', childId: 'c1', type: 'diaper', time: older + 3600000,
      wet: true, solid: false, color: null, tags: [],
    };
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      children: [SYNCED_C1], selectedChildId: 'c1',
      historySinceMs: since, historyHasOlder: true,
    });
    const answer = {
      children: [SYNCED_C1], entries: [oldEntry], measurements: [], treatments: [],
      selectedChildId: 'c1', lastFeed: {}, timers: [],
      historySinceMs: older, historyHasOlder: false,
    };
    vi.mocked(loadFromServer).mockResolvedValueOnce(answer).mockResolvedValueOnce(answer);

    await s().loadOlderHistory();
    expect(loadFromServer).toHaveBeenCalledWith(s().connection, 501, older, {});
    expect(s().entries.map((e) => e.id)).toContain('old-diaper');
    expect(s().historySinceMs).toBe(older);
    expect(s().historyHasOlder).toBe(false);

    await s().refresh({ push: false });
    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[2]).toBe(older);
    expect(s().entries.map((e) => e.id)).toContain('old-diaper');
  });
});

describe('loading more Notes', () => {
  it('fetches another ordinary-notes page without dropping other entries or local notes', async () => {
    const existingNotes: Entry[] = Array.from({ length: 20 }, (_, i) => ({
      id: `note-${i}`, serverId: i + 1, childId: 'c1', type: 'note', time: NOW - i, text: `note ${i}`, tags: [],
    }));
    const localNote: Entry = { id: 'local-note', childId: 'c1', type: 'note', time: NOW, text: 'queued', tags: [] };
    const diaper: Entry = { id: 'diaper-1', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    useAppStore.setState({
      children: [SYNCED_C1], selectedChildId: 'c1',
      entries: [...existingNotes, localNote, diaper],
      notesHasOlder: { '501': true },
    });
    const nextNotes: Entry[] = Array.from({ length: 40 }, (_, i) => ({
      id: `note-${i}`, serverId: i + 1, childId: '501', type: 'note', time: NOW - i, text: `note ${i}`, tags: [],
    }));
    vi.mocked(loadNotesForChild).mockResolvedValueOnce({ notes: nextNotes, hasMore: false });

    await s().loadMoreNotes();

    expect(loadNotesForChild).toHaveBeenCalledWith(s().connection, 501, 40);
    expect(s().entries.filter((e) => e.type === 'note')).toHaveLength(41);
    expect(s().entries).toContainEqual(diaper);
    expect(s().entries).toContainEqual(localNote);
    expect(s().notesVisibleCounts['501']).toBe(40);
    expect(s().notesHasOlder['501']).toBe(false);

    await s().refresh({ push: false });
    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[3]).toEqual({ '501': 40 });
  });
});

describe('flushQueue', () => {
  it('pushes queued entries and clears on success', async () => {
    useAppStore.setState({ children: [SYNCED_C1] });
    h.q = [{ id: 'x', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }];
    useAppStore.setState({ queueCount: 1, queuedIds: ['x'] });
    await s().flushQueue();
    expect(h.pushed).toHaveLength(1);
    expect(h.q).toHaveLength(0);
    expect(s().queueCount).toBe(0);
    // The History marker reads `queuedIds` and must keep doing so: `serverId` is NOT a
    // marker test, since an entry can hold one for reasons unrelated to the queue.
    expect(s().queuedIds).toEqual([]);
  });

  // The queue is the one push path that can discard what the server returned. An entry
  // that reached the server with `serverId == null` locally is off the queue by then,
  // so deleting it takes `detachEntry`'s "never synced" branch: no server DELETE, and
  // the row comes back on the next refresh.
  it('stamps the serverId it gets back, so a later delete reaches the server', async () => {
    const entry: Entry = { id: 'x', childId: 'c1', type: 'sleep', start: NOW - 30 * M, end: NOW, nap: true, tags: [] };
    useAppStore.setState({ children: [SYNCED_C1], entries: [entry], queueCount: 1, queuedIds: ['x'] });
    h.q = [entry];

    await s().flushQueue();
    expect(h.pushed).toHaveLength(1);
    expect(s().entries[0].serverId).toBe(999);

    s().deleteEntry('x');
    await flush();
    expect(h.deleted).toContainEqual({ type: 'sleep', id: 999 });
  });

  it('stamps onto the CURRENT entry list, not the pre-push snapshot', async () => {
    // A save landing mid-flush must not be dropped by the stamp.
    const queued: Entry = { id: 'x', childId: 'c1', type: 'sleep', start: NOW - 30 * M, end: NOW, nap: true, tags: [] };
    const later: Entry = { id: 'y', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    useAppStore.setState({ children: [SYNCED_C1], entries: [queued], queueCount: 1, queuedIds: ['x'] });
    h.q = [queued];

    const run = s().flushQueue();
    useAppStore.setState({ entries: [later, queued] });
    await run;

    expect(s().entries.map((e) => e.id)).toEqual(['y', 'x']);
    expect(s().entries.find((e) => e.id === 'x')?.serverId).toBe(999);
  });

  it('keeps entries that fail to push', async () => {
    h.pushFails = true;
    h.q = [{ id: 'x', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }];
    await s().flushQueue();
    expect(h.q).toHaveLength(1);
    expect(s().queueCount).toBe(1);
    expect(s().queuedIds).toEqual(['x']);
  });

  it('pushes an entry once when two flushes overlap', async () => {
    // `refresh()` fires an un-awaited flush on every successful re-check, so awaiting
    // `flushQueue()` right after it (the queue screen's Retry button) starts a second
    // flush on top of one in flight. Both read the same stored queue, neither has saved
    // yet, and every entry gets POSTed twice.
    useAppStore.setState({ children: [SYNCED_C1] });
    h.q = [{ id: 'x', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }];
    useAppStore.setState({ queueCount: 1, queuedIds: ['x'] });

    await Promise.all([s().flushQueue(), s().flushQueue()]);

    expect(h.pushed).toHaveLength(1);
    expect(h.q).toHaveLength(0);
    expect(s().queueCount).toBe(0);
  });

  it('makes a second caller wait for the flush already running, not return early', async () => {
    // The awaited call has to resolve AFTER the upload, otherwise the queue screen
    // counts the queue mid-flush and reports a successful sync as "Nothing uploaded."
    useAppStore.setState({ children: [SYNCED_C1] });
    h.q = [{ id: 'x', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }];
    useAppStore.setState({ queueCount: 1, queuedIds: ['x'] });

    void s().flushQueue();
    await s().flushQueue();

    expect(h.q).toHaveLength(0);
    expect(h.pushed).toHaveLength(1);
  });

  it('drops each entry from the stored queue as soon as its own push succeeds', async () => {
    // The queue file is what "not on the server yet" means: refresh() merges it back
    // into `entries` so a still-queued row stays visible. Saving once at the end of the
    // run breaks that for the length of the run, and a refresh landing in that window
    // shows the server's copy AND the queued copy.
    useAppStore.setState({ children: [SYNCED_C1] });
    const first = { id: 'x1', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    const second = { id: 'x2', childId: 'c1', type: 'diaper', time: NOW, wet: false, solid: true, color: null, tags: [] };
    h.q = [first, second];
    useAppStore.setState({ queueCount: 2, queuedIds: ['x1', 'x2'] });

    // Snapshot the stored queue as the SECOND push starts: by then the first
    // entry is on the server and must already be out of the file.
    let queueDuringSecondPush: unknown[] = [];
    vi.mocked(pushEntryToServer)
      .mockImplementationOnce(async (_c: unknown, e: unknown) => {
        h.pushed.push(e);
        return 999;
      })
      .mockImplementationOnce(async (_c: unknown, e: unknown) => {
        queueDuringSecondPush = [...h.q];
        h.pushed.push(e);
        return 999;
      });

    await s().flushQueue();

    expect((queueDuringSecondPush as { id: string }[]).map((e) => e.id)).toEqual(['x2']);
    expect(h.q).toHaveLength(0);
    expect(s().queuedIds).toEqual([]);
  });
});

describe('flushPendingOps', () => {
  const child: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW, color: '#fff' };
  const measurement: Measurement = { id: 'weight-1', serverId: 1, childId: 'c1', kind: 'weight', value: 6, date: NOW };
  const entry: Entry = {
    id: 'feeding-1',
    serverId: 1,
    childId: 'c1',
    type: 'feeding',
    start: NOW - 30 * M,
    end: NOW - 10 * M,
    feedType: 'breast',
    method: 'left',
    amount: null,
    tags: [],
  };

  // The measurement/entry payloads reference childId 'c1', so replaying their update
  // ops needs 'c1' synced; the shared `beforeEach` default is deliberately unsynced.
  beforeEach(() => {
    useAppStore.setState({ children: [child] });
  });

  it('replays an update/child op to updateChildOnServer and clears it on success', async () => {
    h.pendingOps = [{ op: 'update', entity: 'child', payload: child }];
    await s().flushPendingOps();
    expect(h.childUpdated).toEqual([child]);
    expect(h.pendingOps).toHaveLength(0);
  });

  // Op payloads are SNAPSHOTS taken at enqueue time and addPendingOp appends without
  // dedup, so two offline renames queue two ops that BOTH carry the original slug.
  // Replaying op1 moves the slug server-side, so op2's snapshot is stale before it is
  // sent: trusting it loses the second rename forever, 404ing on every later flush.
  it('replays a second queued rename against the LIVE slug, not its stale snapshot', async () => {
    h.childSlugOnServer = { '501': 'mira-o' };
    const staleSnapshot = { ...child, slug: 'mira-o' };
    h.pendingOps = [
      { op: 'update', entity: 'child', payload: { ...staleSnapshot, first: 'Mirabel' } },
      { op: 'update', entity: 'child', payload: { ...staleSnapshot, first: 'Mirage' } },
    ];
    useAppStore.setState({ children: [{ ...child, slug: 'mira-o' }] });

    await s().flushPendingOps();

    expect(h.pendingOps).toHaveLength(0);
    expect(h.childUpdated).toHaveLength(2);
    expect((h.childUpdated[1] as Child).slug).toBe('mirabel-slug');
    expect(s().children[0].slug).toBe('mirage-slug');
  });

  it('re-stamps the slug a replayed rename moved, so a later delete is not keyed by a stale one', async () => {
    // Baby Buddy derives the slug from the name, so the replay MOVES it server-side.
    // Keeping the old one locally 404s the next delete: that is how a deleted child
    // comes back.
    h.pendingOps = [{ op: 'update', entity: 'child', payload: { ...child, first: 'Mirabel' } }];
    await s().flushPendingOps();
    expect(s().children[0].slug).toBe('mirabel-slug');
  });

  it('replays an update/measurement op to updateMeasurementOnServer and clears it on success', async () => {
    h.pendingOps = [{ op: 'update', entity: 'measurement', payload: measurement }];
    await s().flushPendingOps();
    expect(h.measUpdated).toEqual([measurement]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('replays an update/entry op to updateEntryOnServer and clears it on success', async () => {
    h.pendingOps = [{ op: 'update', entity: 'entry', payload: entry }];
    await s().flushPendingOps();
    expect(h.updated).toEqual([entry]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('replays a delete/measurement op to deleteMeasurementFromServer and clears it on success', async () => {
    h.pendingOps = [{ op: 'delete', entity: 'measurement', kind: 'weight', serverId: 1 }];
    await s().flushPendingOps();
    expect(h.measDeleted).toEqual([{ kind: 'weight', id: 1 }]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('replays a delete/entry op to deleteEntryFromServer and clears it on success', async () => {
    h.pendingOps = [{ op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 }];
    await s().flushPendingOps();
    expect(h.deleted).toEqual([{ type: 'feeding', id: 1 }]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('retains an op that fails to replay, leaving successful ones cleared', async () => {
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new Error('net'));
    h.pendingOps = [
      { op: 'update', entity: 'child', payload: child },
      { op: 'update', entity: 'measurement', payload: measurement },
    ];
    await s().flushPendingOps();
    expect(h.measUpdated).toEqual([measurement]);
    expect(h.pendingOps).toEqual([{ op: 'update', entity: 'child', payload: child }]);
  });

  it('replays each op exactly once when two flushes overlap', async () => {
    // Foregrounding fires the AppState refresh() (whose success schedules a flush) and
    // the network-state effect within milliseconds, so two concurrent runs are ordinary.
    // Unguarded, both read the same stored log before either removes anything.
    h.pendingOps = [{ op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 }];
    await Promise.all([s().flushPendingOps(), s().flushPendingOps()]);
    expect(h.deleted).toEqual([{ type: 'feeding', id: 1 }]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('makes a second caller wait for the flush already running, not return early', async () => {
    h.pendingOps = [{ op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 }];
    void s().flushPendingOps();
    await s().flushPendingOps();
    expect(h.deleted).toEqual([{ type: 'feeding', id: 1 }]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('keeps an op recorded while a flush is mid-run', async () => {
    // An end-of-run savePendingOps(remaining) would be last-write-wins: an op appended
    // after the run loaded the log gets overwritten by the run's stale survivors list,
    // silently losing an offline edit or delete.
    const appended: PendingOp = { op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 9 };
    h.pendingOps = [{ op: 'update', entity: 'entry', payload: entry }];
    vi.mocked(updateEntryOnServer).mockImplementationOnce(async (_c: unknown, e: unknown) => {
      // An offline delete lands while the replay is on the wire.
      await addPendingOp(appended);
      h.updated.push(e);
    });
    await s().flushPendingOps();
    expect(h.updated).toEqual([entry]);
    expect(h.pendingOps).toEqual([appended]);
  });

  it('drops an op whose target is already gone (404) instead of retrying it forever', async () => {
    // A 404 means the record was deleted elsewhere (or the replayed delete already won
    // a race). Treated as transient it goes back on the log and 404s forever after.
    vi.mocked(deleteEntryFromServer).mockRejectedValueOnce(new ApiError(404, 'Not found.'));
    h.pendingOps = [{ op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 }];
    await s().flushPendingOps();
    expect(h.deleted).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('keeps an op whose failure is network-level (ApiError 0) for the next flush', async () => {
    vi.mocked(deleteEntryFromServer).mockRejectedValueOnce(new ApiError(0, "Couldn't reach server."));
    const op: PendingOp = { op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 };
    h.pendingOps = [op];
    await s().flushPendingOps();
    expect(h.pendingOps).toEqual([op]);
  });

  it('stops the run on 401, keeping every remaining op and making no further calls', async () => {
    // A dead token fails every op identically. The ops stay on file for after
    // reconnect, and refresh()'s session-expiry handling owns telling the user.
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new ApiError(401, 'Invalid token for this server.'));
    h.pendingOps = [
      { op: 'update', entity: 'child', payload: child },
      { op: 'update', entity: 'measurement', payload: measurement },
      { op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 },
    ];
    await s().flushPendingOps();
    expect(h.measUpdated).toHaveLength(0);
    expect(h.deleted).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(3);
  });

  it('is a no-op while offline', async () => {
    useAppStore.setState({ offline: true });
    h.pendingOps = [{ op: 'delete', entity: 'measurement', kind: 'weight', serverId: 1 }];
    await s().flushPendingOps();
    expect(h.measDeleted).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(1);
  });

  it('is a no-op in demo mode', async () => {
    useAppStore.setState({ connection: { mode: 'local' } });
    h.pendingOps = [{ op: 'delete', entity: 'measurement', kind: 'weight', serverId: 1 }];
    await s().flushPendingOps();
    expect(h.measDeleted).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(1);
  });
});

describe('stopTimer', () => {
  it('converts a timer into an entry', async () => {
    useAppStore.setState({
      children: [SYNCED_C1],
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep' }],
    });
    s().stopTimer('t1');
    expect(s().timers).toHaveLength(0);
    expect(s().entries[0].type).toBe('sleep');
    await flush();
    expect(h.pushed).toHaveLength(1);
  });

  // Stopping a timer while genuinely online can leave the entry on the write queue, its
  // History row marked "waiting to upload", until the user pulls to refresh: `commitWrite`
  // makes the rejected push DURABLE (`enqueueEntry`) but nothing DRAINS the queue, since
  // `flushQueue` only runs from hydrate, refresh, and the offline/network transitions.
  it('retries a rejected entry push with no manual refresh', async () => {
    vi.useFakeTimers();
    try {
      h.entryPushFails = 1;
      useAppStore.setState({
        connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
        offline: false,
        children: [SYNCED_C1],
        selectedChildId: 'c1',
        timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep', childId: 'c1' }],
        entries: [],
      });

      s().stopTimer('t1');
      await vi.advanceTimersByTimeAsync(0);
      expect(h.pushed).toHaveLength(0);
      expect(h.q).toHaveLength(1);
      expect(s().queuedIds).toHaveLength(1);

      // No refresh, no foreground, no network event: the retry alone lands it.
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.pushed).toHaveLength(1);
      expect(h.q).toHaveLength(0);
      expect(s().queuedIds).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops retrying once the attempt budget is spent, leaving the entry queued', async () => {
    vi.useFakeTimers();
    try {
      h.pushFails = true; // server stays broken for the whole chain
      useAppStore.setState({
        connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
        offline: false,
        children: [SYNCED_C1],
        selectedChildId: 'c1',
        timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep', childId: 'c1' }],
        entries: [],
      });

      s().stopTimer('t1');
      await vi.advanceTimersByTimeAsync(120000);
      expect(h.q).toHaveLength(1);
      expect(s().queuedIds).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('timer childId attribution', () => {
  it('stamps childId on a quick-started timer and commits the stop to that child', () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [
        { id: 'c1', first: 'A', last: '', birth: 0, color: '#fff' },
        { id: 'c2', first: 'B', last: '', birth: 0, color: '#fff' },
      ],
      selectedChildId: 'c1',
      timers: [],
      entries: [],
    });
    s().startQuickTimer();
    const timer = s().timers[0];
    expect(timer.childId).toBe('c1');

    useAppStore.setState({ selectedChildId: 'c2' });
    s().stopTimer(timer.id);
    expect(s().entries[0].childId).toBe('c1');
  });

  it('a timer with no childId (e.g. a pre-fix widget-started nap) is never attributed to an expecting child when stopped', () => {
    // Exactly the case `stampTimerOwners` declines to migrate, so this fallback chain
    // is what resolves it: still stoppable, never logged against an unborn child.
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [
        { id: 'c1', first: 'A', last: '', birth: NOW - 90 * 86400000, color: '#fff' },
        { id: 'c2', first: 'B', last: '', birth: NOW + 30 * 86400000, color: '#fff', expected: true },
      ],
      selectedChildId: 'c2',
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep' }], // no childId
      entries: [],
    });

    s().stopTimer('t1');

    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].childId).not.toBe('c2');
    expect(s().entries[0].childId).toBe('c1');
  });
});

describe('timer server sync', () => {
  const server = { mode: 'server', serverUrl: 'http://x', token: 't' } as const;
  const syncedChild = { id: 'c1', serverId: 2, first: 'A', last: '', birth: 0, color: '#fff' };
  const localChild = { id: 'c1', first: 'A', last: '', birth: 0, color: '#fff' };
  const syncedTimer = (over: Partial<Timer> = {}): Timer => ({
    id: 't1', activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW - 10 * M, serverId: 77, childId: 'c1', ...over,
  });

  it('POSTs a new timer and stamps its serverId when online', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [] });
    s().startQuickTimer();
    const id = s().timers[0].id;
    await flush();
    expect(h.timerPushed).toHaveLength(1);
    expect(s().timers.find((t) => t.id === id)?.serverId).toBe(555);
  });

  // `mirrorTimerCreate` swallows the failure, so without this retry the timer sits
  // unsynced until a refresh, foreground or reconnect happens to run `flushUnsynced`.
  it('retries a create the server rejected, with no manual refresh', async () => {
    vi.useFakeTimers();
    try {
      h.timerPushFails = 1;
      useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [] });
      s().startQuickTimer();
      const id = s().timers[0].id;
      await vi.advanceTimersByTimeAsync(0);
      expect(s().timers.find((t) => t.id === id)?.serverId).toBeUndefined();

      await vi.advanceTimersByTimeAsync(5000);
      expect(h.timerPushed).toHaveLength(1);
      expect(s().timers.find((t) => t.id === id)?.serverId).toBe(555);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pushes a timer started against an unsynced child once that child lands', async () => {
    vi.useFakeTimers();
    try {
      useAppStore.setState({ connection: server, offline: false, children: [localChild], selectedChildId: 'c1', timers: [] });
      s().startQuickTimer();
      const id = s().timers[0].id;
      await vi.advanceTimersByTimeAsync(0);
      expect(h.timerPushed).toHaveLength(0); // no child serverId to POST against

      // the child reaches the server (as its own push would do)
      useAppStore.setState({ children: [syncedChild] });
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.timerPushed).toHaveLength(1);
      expect(s().timers.find((t) => t.id === id)?.serverId).toBe(555);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not POST a timer while the child is unsynced', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [localChild], selectedChildId: 'c1', timers: [] });
    s().startQuickTimer();
    await flush();
    expect(h.timerPushed).toHaveLength(0);
    expect(s().timers[0].serverId).toBeUndefined();
  });

  it('deletes the orphan when a timer is stopped before its create resolves', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [], entries: [] });
    s().startQuickTimer();
    const id = s().timers[0].id;
    s().stopTimer(id); // stop before the POST resolves: serverId not stamped yet
    await flush();
    expect(h.timerDeleted).toContain(555);
  });

  it('PATCHes a synced timer when edited online', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [syncedTimer()] });
    s().adjustTimerStart('t1', -5);
    await flush();
    expect(h.timerUpdated).toHaveLength(1);
    expect((h.timerUpdated[0] as Timer).serverId).toBe(77);
  });

  it('queues a timer update op when edited offline', async () => {
    useAppStore.setState({ connection: server, offline: true, children: [syncedChild], selectedChildId: 'c1', timers: [syncedTimer()] });
    s().adjustTimerStart('t1', -5);
    await flush();
    expect(h.pendingOps).toContainEqual(expect.objectContaining({ op: 'update', entity: 'timer' }));
    expect(h.timerUpdated).toHaveLength(0);
  });

  it('DELETEs the server timer when a synced timer is stopped online', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [syncedTimer()], entries: [] });
    s().stopTimer('t1');
    await flush();
    expect(h.timerDeleted).toContain(77);
  });

  it('queues a timer delete op when a synced timer is stopped offline', async () => {
    useAppStore.setState({ connection: server, offline: true, children: [syncedChild], selectedChildId: 'c1', timers: [syncedTimer()], entries: [] });
    s().stopTimer('t1');
    await flush();
    expect(h.pendingOps).toContainEqual(expect.objectContaining({ op: 'delete', entity: 'timer', serverId: 77 }));
    expect(h.timerDeleted).toHaveLength(0);
  });

  it('DELETEs the server timer on discard', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [syncedTimer()] });
    s().discardTimer('t1');
    await flush();
    expect(h.timerDeleted).toContain(77);
  });

  it('reconciles server timers on refresh: adds new, drops locally-synced-but-gone, keeps unsynced', async () => {
    useAppStore.setState({
      connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1',
      timers: [syncedTimer({ id: 't5', serverId: 5 }), { id: 't-local', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start: NOW, childId: 'c1' }],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [syncedChild], entries: [], measurements: [], selectedChildId: 'c1',
      lastFeed: {},
      timers: [{ id: 'tsrv6', serverId: 6, childId: 'c1', activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW }],
    });
    await s().refresh();
    expect(s().timers.some((t) => t.serverId === 5)).toBe(false);
    expect(s().timers.some((t) => t.serverId === 6)).toBe(true);
    expect(s().timers.some((t) => t.id === 't-local')).toBe(true);
  });

  // `loadFromServer` reports a failed /api/timers/ fetch as `timers: null`
  // ("unknown"), distinct from `[]` ("known none"). Reconciling null as [] kills a
  // running mirrored timer over one transient failure of that single endpoint.
  it('refresh keeps a running synced timer when the timers fetch failed (timers: null)', async () => {
    useAppStore.setState({
      connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1',
      timers: [syncedTimer({ id: 't5', serverId: 5 })],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [syncedChild], entries: [], measurements: [], selectedChildId: 'c1',
      lastFeed: {},
      timers: null,
    });
    await s().refresh();
    expect(s().offline).toBe(false);
    expect(s().timers.some((t) => t.serverId === 5)).toBe(true);
  });

  it('refresh still drops a synced timer on an EMPTY timers list (a real "none running" answer)', async () => {
    useAppStore.setState({
      connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1',
      timers: [syncedTimer({ id: 't5', serverId: 5 })],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [syncedChild], entries: [], measurements: [], selectedChildId: 'c1',
      lastFeed: {},
      timers: [],
    });
    await s().refresh();
    expect(s().timers.some((t) => t.serverId === 5)).toBe(false); // stopped elsewhere
  });

  it('connect keeps in-memory timers when the timers fetch failed, instead of writing null into state', async () => {
    const localRunning: Timer = { id: 't-local', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start: NOW, childId: 'c1' };
    useAppStore.setState({ connection: null, connected: false, timers: [localRunning] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [syncedChild], entries: [], measurements: [], selectedChildId: 'c1',
      lastFeed: {},
      timers: null,
    });
    await s().connect('http://x', 't');
    expect(s().connected).toBe(true);
    // `connect` spreads `...data` into state, so a null must be caught before it lands.
    // Assert on id only: the post-connect flushUnsynced may already have stamped one.
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0]).toMatchObject({ id: 't-local' });
  });

  it('refresh remaps a server-loaded timer\'s childId from the server id to the local child id', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [syncedChild], entries: [], measurements: [], selectedChildId: 'c1',
      lastFeed: {},
      // `loadFromServer` has no local state to translate with, so the timer's child FK
      // arrives as the SERVER id, not the local id 'c1'.
      timers: [{ id: 'tsrv9', serverId: 9, childId: String(syncedChild.serverId), activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW }],
    });

    await s().refresh();

    const timer = s().timers.find((t) => t.serverId === 9);
    expect(timer?.childId).toBe('c1');
  });

  it('stopping a server-loaded timer writes an entry under the LOCAL child id, not the server id', async () => {
    useAppStore.setState({ connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', timers: [], entries: [] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [syncedChild], entries: [], measurements: [], selectedChildId: 'c1',
      lastFeed: {},
      timers: [{ id: 'tsrv10', serverId: 10, childId: String(syncedChild.serverId), activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW - 10 * M }],
    });
    await s().refresh();
    const timer = s().timers.find((t) => t.serverId === 10);

    s().stopTimer(timer!.id);

    // Left as the server id, this entry would reference a child that does not exist
    // locally: the orphaning the remapping exists to prevent.
    expect(s().entries[0].childId).toBe('c1');
  });

  it('replays queued timer ops on reconnect (flushPendingOps)', async () => {
    useAppStore.setState({ connection: server, offline: false });
    h.pendingOps = [
      { op: 'update', entity: 'timer', payload: syncedTimer({ serverId: 5 }) },
      { op: 'delete', entity: 'timer', serverId: 9 },
    ];
    await s().flushPendingOps();
    expect(h.timerUpdated).toHaveLength(1);
    expect(h.timerDeleted).toContain(9);
  });

  it('flushUnsynced leaves an ownerless timer unpushed rather than filing it under the selection', async () => {
    // A timer hydrate could not attribute (nothing selected then, or an expecting child
    // selected) must not be created server-side under whoever is selected now: the
    // server row would be the misattribution, and deleting it needs another round trip.
    useAppStore.setState({
      connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', measurements: [],
      timers: [{ id: 't-legacy', activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW }],
    });
    await s().flushUnsynced();
    expect(h.timerPushed).toHaveLength(0);
    expect(s().timers[0].serverId).toBeUndefined();
  });

  it('flushUnsynced POSTs an offline-created timer once its child is synced', async () => {
    useAppStore.setState({
      connection: server, offline: false, children: [syncedChild], selectedChildId: 'c1', measurements: [],
      timers: [{ id: 't-local', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start: NOW, childId: 'c1' }],
    });
    await s().flushUnsynced();
    expect(h.timerPushed).toHaveLength(1);
    expect(s().timers[0].serverId).toBe(555);
  });
});

describe('timer persistence across restarts', () => {
  const savedTimer = (id: string): Timer => ({ id, activity: 'sleep', name: 'Sleep', start: NOW - 5 * M, saveAs: 'sleep' });

  it('restores persisted timers on hydrate (real connection)', async () => {
    const saved = [savedTimer('t9')];
    h.timers = saved;
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    await s().hydrate();
    expect(s().timers).toEqual(saved);
  });

  it('restores persisted timers when the server is unreachable at launch', async () => {
    const saved = [savedTimer('t8')];
    h.timers = saved;
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));
    await s().hydrate();
    await flush(); // the unreachable verdict now comes from the background refresh
    expect(s().offline).toBe(true);
    expect(s().timers).toEqual(saved);
  });

  it('hydrate keeps a persisted synced timer when only the timers fetch failed (timers: null)', async () => {
    const saved = [{ ...savedTimer('t7'), serverId: 7, childId: 'c1' }];
    h.timers = saved;
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [], entries: [], measurements: [], selectedChildId: '',
      lastFeed: {},
      timers: null,
    });
    await s().hydrate();
    await flush(); // the null-guard now lives in the background refresh; let it run
    expect(s().offline).toBe(false);
    expect(s().timers).toEqual(saved);
  });

  it('prefers persisted timers over the demo seed', async () => {
    const saved = [savedTimer('tD')];
    h.timers = saved;
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    await s().hydrate();
    expect(s().timers).toEqual(saved);
  });

  it('persists timers when a quick timer is started', async () => {
    h.timers = [];
    vi.mocked(saveTimers).mockClear();
    s().startQuickTimer();
    expect(saveTimers).toHaveBeenCalled();
    expect(h.timers).toHaveLength(1);
  });

  it('persists the now-empty list on disconnect', () => {
    useAppStore.setState({ timers: [savedTimer('t1')] });
    vi.mocked(saveTimers).mockClear();
    s().disconnect();
    expect(saveTimers).toHaveBeenLastCalledWith([]);
    expect(h.timers).toEqual([]);
  });
});

// Every timer source stamps a `childId`, so the only ownerless timers left are ones
// persisted by an older build. Hydrate gives them an owner once, on load.
describe('hydrate migrates ownerless timers', () => {
  const ownerless = (id = 't1'): Timer => ({ id, activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep' });
  const born = (id: string): Child => ({ id, first: id, last: '', birth: NOW - 90 * 86400000, color: '#fff' });
  const entityStore = (children: Child[], selectedChildId: string) =>
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children,
      entries: [],
      measurements: [],
      selectedChildId,
      lastFeed: {},
      legacyLastFeed: null,
    });

  it('stamps the selected child onto a timer persisted before stamping existed', async () => {
    h.timers = [ownerless()];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    entityStore([born('c1'), born('c2')], 'c2');

    await s().hydrate();

    expect(s().timers).toEqual([{ ...ownerless(), childId: 'c2' }]);
    // Durable, so the next launch has nothing left to migrate.
    expect(h.timers).toEqual([{ ...ownerless(), childId: 'c2' }]);
  });

  it('stamps on a server-mode cold start too, from the entity store selection', async () => {
    h.timers = [ownerless()];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    entityStore([born('c1')], 'c1');

    await s().hydrate();

    expect(s().timers).toEqual([{ ...ownerless(), childId: 'c1' }]);
  });

  it('leaves an owned timer exactly as it was, including a non-selected child\'s', () => {
    // Never a re-point: a sibling's running nap belongs to the sibling however long
    // the app sat closed.
    const mine: Timer = { ...ownerless('t1'), childId: 'c1' };
    const sibling: Timer = { ...ownerless('t2'), childId: 'c2' };
    h.timers = [mine, sibling];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    entityStore([born('c1'), born('c2')], 'c1');

    return s().hydrate().then(() => {
      expect(s().timers).toEqual([mine, sibling]);
    });
  });

  it('refuses to hand a timer to an expecting child, and never drops it', async () => {
    // An expecting child's `birth` is a due date, so nothing can be logged against them.
    // Unstamped keeps the migration lossless; `stopTimer`'s fallback chain resolves it.
    const expecting: Child = { id: 'due', first: 'Bean', last: '', birth: NOW + 30 * 86400000, color: '#fff', expected: true };
    h.timers = [ownerless()];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    entityStore([born('c1'), expecting], 'due');

    await s().hydrate();

    expect(s().timers).toEqual([ownerless()]);
  });

  it('leaves a timer unstamped when nothing is selected to stamp it with', async () => {
    h.timers = [ownerless()];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    entityStore([born('c1')], '');

    await s().hydrate();

    expect(s().timers).toEqual([ownerless()]);
  });

  it('has no roster to stamp against with no connection, and leaves timers alone', async () => {
    // The no-connection branch reads no entity store at all, so there is no child
    // list and no selection to attribute a timer to.
    h.timers = [ownerless()];
    vi.mocked(loadConnection).mockResolvedValueOnce(null);

    await s().hydrate();

    expect(s().timers).toEqual([ownerless()]);
  });
});

describe('mergeQueuedEntries', () => {
  const mk = (id: string, serverId?: number): Entry => ({
    id,
    serverId,
    childId: 'c1',
    type: 'diaper',
    time: NOW,
    wet: true,
    solid: false,
    color: null,
    tags: [],
  });

  it('prepends queued entries (newest first) onto the server entries', () => {
    const merged = mergeQueuedEntries([mk('s1', 1)], [mk('q1')]);
    expect(merged.map((e) => e.id)).toEqual(['q1', 's1']);
  });

  it('returns just the server entries when nothing is queued', () => {
    expect(mergeQueuedEntries([mk('s1', 1)], [])).toEqual([mk('s1', 1)]);
  });
});

describe('mergeUnsynced', () => {
  const mkChild = (id: string, serverId?: number): Child => ({
    id,
    serverId,
    first: 'A',
    last: '',
    birth: NOW,
    color: '#fff',
  });

  it('prepends a serverId==null local not present in the server list', () => {
    const merged = mergeUnsynced([mkChild('s1', 1)], [mkChild('local1')]);
    expect(merged.map((c) => c.id)).toEqual(['local1', 's1']);
  });

  it('excludes a local that has a serverId', () => {
    const merged = mergeUnsynced([mkChild('s1', 1)], [mkChild('local1', 2)]);
    expect(merged.map((c) => c.id)).toEqual(['s1']);
  });

  it('excludes a local whose id is already in the server list (belt-and-suspenders)', () => {
    const merged = mergeUnsynced([mkChild('dup', 1)], [mkChild('dup')]);
    expect(merged.map((c) => c.id)).toEqual(['dup']);
  });

  it('keeps a record created mid-fetch even once its push has stamped a serverId', () => {
    // The answer went out before this record existed, and its own push stamped a
    // serverId before the apply ran, so `serverId == null` no longer recognises it as
    // unsynced. Absence from the pre-fetch snapshot is what proves it is newer.
    const merged = mergeUnsynced([mkChild('s1', 1)], [mkChild('mid', 9), mkChild('s1', 1)], [mkChild('s1', 1)]);
    expect(merged.map((c) => c.id)).toEqual(['mid', 's1']);
  });

  it('still drops a record deleted server-side, which the snapshot DID contain', () => {
    // Why "keep every local the answer omits" would be wrong: this record existed
    // before the fetch and the answer no longer lists it, so it was genuinely deleted
    // elsewhere and must not be resurrected on every refresh.
    const merged = mergeUnsynced([mkChild('s1', 1)], [mkChild('gone', 7), mkChild('s1', 1)], [mkChild('gone', 7), mkChild('s1', 1)]);
    expect(merged.map((c) => c.id)).toEqual(['s1']);
  });

  it('behaves exactly as before when no snapshot is passed', () => {
    // `connect` and `adopt` have no pre-fetch snapshot. An absent one must mean "cannot
    // tell", not "every local record is new", or they would resurrect server deletions.
    const local = [mkChild('synced', 7), mkChild('offline')];
    expect(mergeUnsynced([mkChild('s1', 1)], local).map((c) => c.id)).toEqual(['offline', 's1']);
  });

  it('returns just the server list when nothing is unsynced', () => {
    expect(mergeUnsynced([mkChild('s1', 1)], [])).toEqual([mkChild('s1', 1)]);
  });
});

describe('mergeHeldBackEntries', () => {
  // `heldBack` is a STORED fact (see `commitWrite`), never inferred from the owning
  // child's `expected` state or a timestamp comparison. It defaults to false.
  const mkEntry = (id: string, childId: string, heldBack = false): Entry => ({
    id,
    childId,
    type: 'note',
    time: NOW,
    text: 'note',
    tags: [],
    heldBack,
  });
  const expecting: Child = { id: 'due1', first: 'Sky', last: '', birth: NOW + 30 * 86400000, color: '#eee', expected: true };
  const born: Child = { id: 'c1', first: 'Mira', last: '', birth: NOW, color: '#fff' };

  it('prepends a local entry flagged heldBack', () => {
    const merged = mergeHeldBackEntries([mkEntry('s1', 'c1')], [mkEntry('note1', 'due1', true)], [born, expecting]);
    expect(merged.map((e) => e.id)).toEqual(['note1', 's1']);
  });

  it('excludes a local entry NOT flagged heldBack, even against an expecting child (the ordinary queued-entry case stays mergeQueuedEntries\' job)', () => {
    const merged = mergeHeldBackEntries([mkEntry('s1', 'c1')], [mkEntry('note1', 'due1')], [born, expecting]);
    expect(merged.map((e) => e.id)).toEqual(['s1']);
  });

  it('excludes a local held-back entry already present (by id) in the base list, so it is never duplicated', () => {
    const merged = mergeHeldBackEntries([mkEntry('note1', 'due1', true)], [mkEntry('note1', 'due1', true)], [born, expecting]);
    expect(merged.map((e) => e.id)).toEqual(['note1']);
  });

  it('excludes a held-back entry whose owning child is no longer in the given children list (referential-integrity guard against a deleted child)', () => {
    const merged = mergeHeldBackEntries([mkEntry('s1', 'c1')], [mkEntry('note1', 'due1', true)], [born]);
    expect(merged.map((e) => e.id)).toEqual(['s1']);
  });

  it('returns the base list unchanged when nothing is held back', () => {
    expect(mergeHeldBackEntries([mkEntry('s1', 'c1')], [mkEntry('note1', 'c1')], [born])).toEqual([mkEntry('s1', 'c1')]);
  });
});

describe('queued entries survive killing the app', () => {
  const queuedEntry = (id: string): Entry => ({
    id,
    childId: 'c1',
    type: 'diaper',
    time: NOW,
    wet: true,
    solid: false,
    color: null,
    tags: [],
  });
  // A child returned by `loadFromServer` always carries a serverId: a serverId-less
  // one here would be a fixture bug, not a state the app can be in.
  const mira = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' };

  it('restores a queued entry into `entries` on hydrate when the server is reachable', async () => {
    h.q = [queuedEntry('e1')];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [
        { id: 'srv-1', serverId: 5, childId: 'c1', type: 'feeding', start: NOW - 60 * M, end: NOW - 40 * M, feedType: 'breast', method: 'left', amount: null, tags: [] },
      ],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    // Cache-first: visible straight off hydrate, nothing flushed yet.
    expect(s().entries.map((e) => e.id)).toEqual(['e1']);
    expect(s().queueCount).toBe(1);
    await flush();
    expect(s().entries.map((e) => e.id)).toEqual(['e1', 'srv-1']);
  });

  it('restores a queued entry into `entries` when the server is unreachable at launch', async () => {
    h.q = [queuedEntry('e2')];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));
    await s().hydrate();
    await flush();
    expect(s().offline).toBe(true);
    expect(s().entries).toEqual([queuedEntry('e2')]);
    expect(s().queueCount).toBe(1);
  });

  it('restores an entity-store-only entry (never queued) when the server is unreachable at launch, without wiping the durable store', async () => {
    // An expecting child's entries live ONLY in the entity store, never on the write
    // queue. Building `entries` from the queue alone in the unreachable branch gives
    // `entries` a new reference, and the persistence subscription then writes that
    // queue-only list straight over the durable store, losing the rest for good.
    const storedOnly: Entry = { id: 'storedOnly', childId: 'c1', tags: [], type: 'note', time: NOW, text: 'entity-store only' };
    h.q = []; // nothing on the retry queue: this is NOT the queued-entry case above
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
      entries: [storedOnly],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));

    await s().hydrate();
    await flush();

    expect(s().offline).toBe(true);
    expect(s().entries.find((e) => e.id === 'storedOnly')).toBeDefined();
    expect(vi.mocked(saveEntries).mock.calls.at(-1)?.[0]).toContainEqual(storedOnly);
  });

  it('Finding 3: children and measurements also survive hydrate when the server is unreachable at cold start (not just entries)', async () => {
    // Left empty on a cold start, Home renders the no-child card, and re-adding the
    // baby makes `saveChild` set `children: [newChild]`, which the persistence
    // subscription writes over the durable store, erasing the expecting child (and
    // orphaning its notes) that `loadEntities()` had all along.
    const expectingChild: Child = { id: 'localDue', first: 'Sky', last: '', birth: NOW + 30 * 86400000, color: '#eee', expected: true };
    const note: Entry = { id: 'noteDue', childId: 'localDue', tags: [], type: 'note', time: NOW, text: 'Scan: 20 weeks, all clear', heldBack: true };
    const meas: Measurement = { id: 'measDue', childId: 'localDue', kind: 'weight', value: 3.2, date: NOW };
    h.q = [];
    // A genuine fresh cold start: nothing yet in memory (the shared beforeEach
    // seeds a non-empty `children` for other tests' convenience).
    useAppStore.setState({ children: [], entries: [], measurements: [] });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [expectingChild],
      entries: [note],
      measurements: [meas],
      selectedChildId: 'localDue',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));

    await s().hydrate();
    await flush();

    expect(s().offline).toBe(true);
    expect(s().children.find((c) => c.id === 'localDue')).toBeDefined();
    expect(s().measurements.find((m) => m.id === 'measDue')).toBeDefined();
    expect(vi.mocked(saveChildren).mock.calls.at(-1)?.[0]).toContainEqual(expectingChild);
  });

  it('Fix 2: selectedChildId and lastFeed also survive hydrate when the server is unreachable at cold start', async () => {
    // With `children` restored but `selectedChildId` stuck at '', `DashboardContent`'s
    // `hasChild` reads true while `selectedChild` is undefined, so `expected` is false
    // and it falls through to the activity tiles for an unborn baby.
    const expectingChild: Child = { id: 'localDue', first: 'Sky', last: '', birth: NOW + 30 * 86400000, color: '#eee', expected: true };
    const note: Entry = { id: 'noteDue', childId: 'localDue', tags: [], type: 'note', time: NOW, text: 'Scan: 20 weeks, all clear', heldBack: true };
    h.q = [];
    useAppStore.setState({ children: [], entries: [], measurements: [], selectedChildId: '' });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [expectingChild],
      entries: [note],
      measurements: [],
      selectedChildId: 'localDue',
      lastFeed: { localDue: { feedType: 'formula', method: 'bottle' } },
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));

    await s().hydrate();
    await flush();

    expect(s().offline).toBe(true);
    expect(s().selectedChildId).toBe('localDue');
    // What DashboardContent actually branches on: the selected child resolves and
    // is seen as expecting, not undefined falling through to the activity tiles.
    const selectedChild = s().children.find((c) => c.id === s().selectedChildId);
    expect(selectedChild).toBeDefined();
    expect(selectedChild?.expected).toBe(true);
    expect(s().lastFeed).toEqual({ localDue: { feedType: 'formula', method: 'bottle' } });
  });

  it('does not duplicate the entry after it flushes and a later refresh returns the server copy', async () => {
    h.q = [queuedEntry('e3')];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].id).toBe('e3');

    // hydrate's fire-and-forget flushQueue() pushes it and clears the persisted
    // queue, but does NOT touch `entries` (matches existing flushQueue behavior).
    await flush();
    expect(h.q).toHaveLength(0);
    expect(s().entries).toHaveLength(1);

    // The next refresh sees it server-side: refresh()'s full `...data` replace
    // swaps the local copy for the server one.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [{ id: 'diaper-9', serverId: 9, childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].id).toBe('diaper-9');
  });

  it('keeps a still-queued entry visible across a successful refresh', async () => {
    // refresh() must merge the write queue back into `entries` the way hydrate() does,
    // or the first successful re-check replaces `entries` with server data alone and
    // the row disappears from History. This entry never flushes, so without the merge
    // it is invisible forever, and it is the row "waiting to upload" exists for.
    h.pushFails = true;
    h.q = [queuedEntry('e3')];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    await flush();
    expect(s().entries.map((e) => e.id)).toEqual(['e3']);

    // The re-check succeeds and the server still knows nothing about it.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    await flush();

    expect(h.q).toHaveLength(1);
    expect(s().entries.map((e) => e.id)).toEqual(['e3']);
    expect(s().queuedIds).toEqual(['e3']);
  });
});

describe('offline-created children/measurements survive a cold hydrate (server mode)', () => {
  const mira = { id: 'c1', first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' };

  it('recovers a persisted serverId==null child from loadEntities when the server reload omits it', async () => {
    const localChild: Child = { id: 'localY', first: 'Persisted', last: 'Local', birth: NOW, color: '#abc' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [localChild],
      entries: [],
      measurements: [],
      selectedChildId: 'localY',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    await flush(); // let the background refresh finish its merge
    expect(s().children.map((c) => c.id)).toEqual(['localY', 'c1']);
  });

  it('keeps selectedChildId pointing at a local-only child when the server reload omits it', async () => {
    // Taking `data.selectedChildId` unconditionally silently deselects an offline-only
    // child on the next cold start, back to whatever the server preferred.
    const localChild: Child = { id: 'localY', first: 'Persisted', last: 'Local', birth: NOW, color: '#abc' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [localChild],
      entries: [],
      measurements: [],
      selectedChildId: 'localY',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    await flush();
    expect(s().children.map((c) => c.id)).toEqual(['localY', 'c1']);
    expect(s().selectedChildId).toBe('localY');
    expect(s().children.some((c) => c.id === s().selectedChildId)).toBe(true);
  });

  it('recovers a persisted serverId==null measurement from loadEntities when the server reload omits it', async () => {
    const localMeasurement: Measurement = { id: 'localN', childId: 'c1', kind: 'height', value: 60, date: NOW };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [mira],
      entries: [],
      measurements: [localMeasurement],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    expect(s().measurements.map((m) => m.id)).toEqual(['localN']);
  });

  // Entries use the queue-only merge (mergeQueuedEntries), NOT mergeUnsynced: a
  // serverId==null entry that was persisted but never queued (it already flushed)
  // must not reappear via loadEntities, or a flushed entry shows up twice.
  it('does NOT merge a persisted serverId==null entry that is not in the queue', async () => {
    const persistedEntry: Entry = {
      id: 'persisted-e',
      childId: 'c1',
      type: 'diaper',
      time: NOW,
      wet: true,
      solid: false,
      color: null,
      tags: [],
    };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [],
      entries: [persistedEntry],
      measurements: [],
      selectedChildId: '',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [mira],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().hydrate();
    await flush();
    expect(s().entries.map((e) => e.id)).not.toContain('persisted-e');
  });
});

// Blocking the splash on the complete server load strands every cold start away from
// the home LAN, where the server address black-holes rather than refusing. Cache-first
// instead: hydrate populates state from the durable entity store and finishes
// immediately, handing the fetch-reconcile-merge to a background `refresh()`.
describe('cache-first hydrate (server mode)', () => {
  const storedChild: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' };
  const storedEntry: Entry = { id: 'stored-1', childId: 'c1', type: 'note', time: NOW - 60 * M, text: 'from the entity store', tags: [] };

  it('does not extend the activity cutoff to an old cached note or milestone', async () => {
    useAppStore.setState({ hydrating: true, connection: null, connected: false, children: [], entries: [] });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [storedChild],
      entries: [storedEntry, { id: 'old-milestone', childId: 'c1', type: 'milestone', time: NOW - 30 * 86400000, key: 'smile', text: 'Smiled', tags: [] }],
      measurements: [], selectedChildId: 'c1', lastFeed: {}, legacyLastFeed: null,
    });
    await s().hydrate();
    await flush();
    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[2]).toBeGreaterThan(NOW);
  });

  it('finishes hydrating on cached data BEFORE the server load settles, then merges the refresh result', async () => {
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ hydrating: true, connection: null, connected: false, children: [], entries: [], selectedChildId: '' });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [storedChild],
      entries: [storedEntry],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: { c1: { feedType: 'formula', method: 'bottle' } },
      legacyLastFeed: null,
    });
    // A black-holed server: the load neither resolves nor rejects until told to.
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    await s().hydrate();

    expect(s().hydrating).toBe(false);
    expect(s().connected).toBe(true);
    expect(s().offline).toBe(false); // nothing failed yet: refresh decides offline, not hydrate
    expect(s().children.map((c) => c.id)).toEqual(['c1']);
    expect(s().entries.map((e) => e.id)).toEqual(['stored-1']);
    expect(s().selectedChildId).toBe('c1');
    expect(s().lastFeed).toEqual({ c1: { feedType: 'formula', method: 'bottle' } });

    // The background refresh nominated the persisted selection: children were populated
    // from the entity store BEFORE the refresh read them. Ordering matters even though
    // the id no longer decides WHICH children are fetched: a refresh that read an empty
    // child list nominates the server's first child and moves the selection off.
    await flush();
    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[1]).toBe(501);

    // Let the hanging load settle (refreshInFlight is module state: a test that leaves
    // it pending wedges every later refresh in this file). Every per-type request
    // answered (`incompleteSlices` names no slice), so this is a WHOLE answer and the
    // cached note it omits was genuinely deleted server-side: it must not survive.
    resolveLoad({
      treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
      entries: [{ id: 'srv-1', serverId: 5, childId: '501', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: {},
    });
    await flush();
    expect(s().entries.map((e) => e.id)).toEqual(['srv-1']);
    expect(s().children.map((c) => c.id)).toEqual(['c1']); // local id preserved by reconcile
    expect(s().selectedChildId).toBe('c1');
  });

  it('keeps the cached entries when the background refresh came back INCOMPLETE', async () => {
    // The cold start opens on the cached note, the background refresh's notes
    // request times out, and its answer arrives without the note. Believing it
    // drops the note from state, and the persistence subscription then removes
    // the month chunk that held it.
    useAppStore.setState({ hydrating: true, connection: null, connected: false, children: [], entries: [], selectedChildId: '' });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [storedChild],
      entries: [storedEntry],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 }],
      entries: [{ id: 'srv-1', serverId: 5, childId: '501', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': ['note', 'bath', 'milestone'] },
    });
    vi.mocked(saveEntries).mockClear();

    await s().hydrate();
    await flush();

    expect(s().entries.map((e) => e.id)).toEqual(['srv-1', 'stored-1']);
    for (const [written] of vi.mocked(saveEntries).mock.calls) expect(written).toContainEqual(storedEntry);
  });

  it('a 401 at cold start opens on cached data, then the background refresh clears the session', async () => {
    useAppStore.setState({ hydrating: true, connection: null, connected: false, connectError: null, children: [], entries: [] });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [storedChild],
      entries: [],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new ApiError(401, 'Invalid token for this server.'));

    await s().hydrate();

    expect(s().hydrating).toBe(false);
    expect(s().connected).toBe(true);

    await flush();
    expect(s().connection).toBeNull();
    expect(s().connected).toBe(false);
    expect(s().connectError).toBe('Session expired — please reconnect.');
  });

  it('a fresh-connect cold start with an empty entity store still opens immediately', async () => {
    // The accepted trade: nothing cached yet means a briefly empty dashboard while
    // the first refresh runs, never a splash held hostage by the fetch.
    let rejectLoad!: (e: unknown) => void;
    useAppStore.setState({ hydrating: true, connection: null, connected: false });
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((_res, rej) => (rejectLoad = rej)) as never);

    await s().hydrate();

    expect(s().hydrating).toBe(false);
    expect(s().connected).toBe(true);
    expect(s().children).toEqual([]);
    expect(s().entries).toEqual([]);

    // Settle the hanging load (refreshInFlight is module state, see above).
    rejectLoad(new Error('network'));
    await flush();
    expect(s().offline).toBe(true);
  });

  // `hydrate()` starts a refresh it deliberately does not await. A caller that awaits
  // `refresh()` straight afterwards must therefore JOIN that one, not be told "already
  // busy, you are done": the Android background reminder worker does exactly this on a
  // cold wake, and an instant resolve had it reconcile the OS alarm set against the
  // stale cached data, stamp the sync as successful, and then tear the headless JS
  // context down on top of hydrate's own in-flight fetch.
  describe('a refresh awaited while one is in flight', () => {
    /** Resolves on a MACROTASK, so a caller that only drains microtasks cannot
     *  accidentally observe the answer and pass for the wrong reason. */
    function slowServerLoad(delayMs = 5) {
      vi.mocked(loadFromServer).mockImplementationOnce(
        () =>
          new Promise((res) =>
            setTimeout(
              () =>
                res({
                  treatments: [],
                  children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
                  entries: [{ id: 'srv-1', serverId: 5, childId: '501', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }],
                  timers: [],
                  selectedChildId: '501',
                  lastFeed: {},
                  measurements: [],
                  incompleteSlices: {},
                }),
              delayMs,
            ),
          ) as never,
      );
    }

    it('waits for the server answer instead of resolving instantly (background worker cold path)', async () => {
      useAppStore.setState({ hydrating: true, connection: null, connected: false, children: [], entries: [], selectedChildId: '' });
      vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
      vi.mocked(loadEntities).mockResolvedValueOnce({
        children: [storedChild],
        entries: [storedEntry],
        measurements: [],
        selectedChildId: 'c1',
        lastFeed: {},
        legacyLastFeed: null,
      });
      slowServerLoad();

      // Verbatim the worker's two lines.
      await useAppStore.getState().hydrate();
      await useAppStore.getState().refresh();

      // Server data, not the cache: the awaited refresh really fetched.
      expect(s().entries.map((e) => e.id)).toEqual(['srv-1']);
      expect(s().offline).toBe(false);
      expect(vi.mocked(loadFromServer)).toHaveBeenCalledTimes(1); // joined, not a second fetch
    });

    it('reports the FAILURE of the joined refresh through `offline`', async () => {
      // The same cold path with an unreachable server. `refresh()` never rethrows, so
      // `offline` is the only signal the worker has that it must not stamp the sync.
      useAppStore.setState({ hydrating: true, connection: null, connected: false, offline: false, children: [], entries: [] });
      vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
      vi.mocked(loadFromServer).mockImplementationOnce(
        () => new Promise((_res, rej) => setTimeout(() => rej(new Error('network')), 5)) as never,
      );

      await useAppStore.getState().hydrate();
      await expect(useAppStore.getState().refresh()).resolves.toBeUndefined();

      expect(s().offline).toBe(true);
    });

    it('joins two concurrent callers onto a single fetch, both awaiting the answer', async () => {
      useAppStore.setState({ hydrating: false, connection: { mode: 'server', serverUrl: 'http://x', token: 't' }, connected: true, children: [], entries: [], selectedChildId: '' });
      slowServerLoad();

      const first = s().refresh();
      const second = s().refresh();
      await Promise.all([first, second]);

      expect(vi.mocked(loadFromServer)).toHaveBeenCalledTimes(1);
      expect(s().entries.map((e) => e.id)).toEqual(['srv-1']);
    });

    it('releases the join so the NEXT refresh fetches again', async () => {
      useAppStore.setState({ hydrating: false, connection: { mode: 'server', serverUrl: 'http://x', token: 't' }, connected: true, children: [], entries: [], selectedChildId: '' });
      slowServerLoad();
      await s().refresh();
      slowServerLoad();
      await s().refresh();
      expect(vi.mocked(loadFromServer)).toHaveBeenCalledTimes(2);
    });
  });
});

describe('new timers are added to the bottom of the list', () => {
  const existing = (id: string): Timer => ({ id, activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep' });

  it('startQuickTimer appends the new timer after existing ones', () => {
    useAppStore.setState({ timers: [existing('t-old')] });
    s().startQuickTimer();
    expect(s().timers).toHaveLength(2);
    expect(s().timers[0].id).toBe('t-old');
    expect(s().timers[1].id).not.toBe('t-old');
  });

  it('a live-interval save appends the running timer after existing ones', () => {
    useAppStore.setState({ timers: [existing('t-old')] });
    s().openSheet('feeding');
    s().setOngoing();
    s().save();
    expect(s().timers).toHaveLength(2);
    expect(s().timers[0].id).toBe('t-old');
    expect(s().timers[1].saveAs).toBe('feeding');
  });
});

describe('edit / delete entry', () => {
  const seedFeeding = () =>
    useAppStore.setState({
      entries: [
        { id: 'feeding-1', serverId: 1, childId: 'c1', type: 'feeding', start: NOW - 30 * M, end: NOW - 10 * M, feedType: 'breast', method: 'left', amount: null, tags: [] },
      ],
    });

  // Ordinary server-mode edit/delete needs 'c1' synced: updating an entry (and
  // re-creating one via undoDelete) is gated on the owning child's serverId, unlike
  // deleting and offline-editing, which key off the entry's own.
  beforeEach(() => {
    useAppStore.setState({ children: [SYNCED_C1] });
  });

  it('openEdit anchors absolute time; save updates in place + pushes update', async () => {
    seedFeeding();
    s().openEdit('feeding-1');
    expect(s().editingId).toBe('feeding-1');
    expect(s().te.endAbs).toBe(NOW - 10 * M);
    expect(s().te.durationMin).toBe(20);
    s().setTE({ method: 'right' });
    s().save();
    expect(s().entries).toHaveLength(1);
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.id).toBe('feeding-1');
    expect(e.method).toBe('right');
    expect(e.start).toBe(NOW - 30 * M);
    expect(e.end).toBe(NOW - 10 * M);
    expect(s().editingId).toBeNull();
    await flush();
    expect(h.updated).toHaveLength(1);
  });

  it('tapping an Ended chip switches end off the edit anchor', () => {
    seedFeeding();
    s().openEdit('feeding-1');
    expect(s().te.endAbs).toBe(NOW - 10 * M);
    s().setEnded(0);
    expect(s().te.endAbs).toBeUndefined();
    expect(s().te.endAgoMin).toBe(0);
  });

  it('deleteEntry removes locally and deletes on server', async () => {
    seedFeeding();
    s().deleteEntry('feeding-1');
    expect(s().entries).toHaveLength(0);
    await flush();
    expect(h.deleted).toHaveLength(1);
  });

  it('offline edit of a synced entry records an update pending op instead of pushing', async () => {
    seedFeeding();
    useAppStore.setState({ offline: true });
    s().openEdit('feeding-1');
    s().setTE({ method: 'right' });
    s().save();
    await flush();
    expect(h.updated).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(1);
    expect(h.pendingOps[0]).toMatchObject({ op: 'update', entity: 'entry' });
    expect((h.pendingOps[0] as { payload: Entry }).payload.id).toBe('feeding-1');
  });

  it('online edit of a synced entry does NOT record a pending op', async () => {
    seedFeeding();
    s().openEdit('feeding-1');
    s().setTE({ method: 'right' });
    s().save();
    await flush();
    expect(h.updated).toHaveLength(1);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('offline delete of a synced entry records a delete pending op and still removes locally', async () => {
    seedFeeding();
    useAppStore.setState({ offline: true });
    s().deleteEntry('feeding-1');
    expect(s().entries).toHaveLength(0);
    await flush();
    expect(h.deleted).toHaveLength(0);
    expect(h.pendingOps).toEqual([{ op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 }]);
  });

  it('deleteEntry shows an Undo toast and undoDelete restores + re-creates the entry', async () => {
    seedFeeding();
    s().deleteEntry('feeding-1');
    expect(s().entries).toHaveLength(0);
    expect(s().toast).toBe('Deleted');
    expect(s().toastAction?.label).toBe('Undo');
    await flush();
    expect(h.deleted).toHaveLength(1);

    s().undoDelete();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].id).toBe('feeding-1');
    expect(s().toast).toBeNull();
    await flush();
    expect(h.pushed).toHaveLength(1);
  });

  it('undoDelete restores locally without a server round-trip for an offline delete', async () => {
    seedFeeding();
    useAppStore.setState({ offline: true });
    s().deleteEntry('feeding-1');
    expect(s().entries).toHaveLength(0);
    await flush();
    expect(h.deleted).toHaveLength(0);

    s().undoDelete();
    expect(s().entries).toHaveLength(1);
    await flush();
    expect(h.pushed).toHaveLength(0);
  });

  it('undoDelete cancels the queued offline pending-delete op so it does not replay on reconnect', async () => {
    seedFeeding();
    useAppStore.setState({ offline: true });
    s().deleteEntry('feeding-1');
    expect(s().entries).toHaveLength(0);
    await flush();
    expect(h.pendingOps).toEqual([{ op: 'delete', entity: 'entry', entryType: 'feeding', serverId: 1 }]);

    s().undoDelete();
    expect(s().entries).toHaveLength(1);
    await flush();
    // Or a later flushPendingOps deletes the just-restored entry from the server.
    expect(h.pendingOps).toHaveLength(0);
  });
});

describe('editing a record keeps it with the child it belongs to', () => {
  // A record belongs to whoever it was about, not to whoever happens to be selected
  // while it is edited. Stamping the selected child onto it also PATCHes `child:`,
  // which moves the server row to the sibling too.
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const theo: Child = { id: 'localTheo', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' };
  const miraFeed: Entry = { id: 'f1', serverId: 11, childId: 'localMira', tags: [], type: 'feeding', start: NOW - 30 * M, end: NOW - 10 * M, feedType: 'breast', method: 'left', amount: null };

  beforeEach(() => {
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localTheo' });
  });

  it("an entry edit made while a sibling is selected stays with the entry's own child", async () => {
    useAppStore.setState({ entries: [miraFeed] });
    s().openEdit('f1');
    s().setTE({ method: 'right' });
    s().save();

    expect(s().entries[0].childId).toBe('localMira');
    await flush();
    expect((h.updated[0] as Entry).childId).toBe('localMira');
    // ...and the PATCH is addressed to Mira's server row, not Theo's.
    expect(vi.mocked(updateEntryOnServer).mock.calls.at(-1)?.[2]).toBe(1);
  });

  it("a measurement edit made while a sibling is selected stays with the measurement's own child", async () => {
    useAppStore.setState({
      measurements: [{ id: 'weight-1', serverId: 7, childId: 'localMira', kind: 'weight', value: 5.0, date: NOW }],
    });
    s().openEditMeasurement('weight-1');
    s().saveMeasurement(6.0, NOW);

    expect(s().measurements[0].childId).toBe('localMira');
    await flush();
    expect((h.measUpdated[0] as Measurement).childId).toBe('localMira');
  });

  it('converting an entry back into a live timer keeps it with the entry\'s own child', async () => {
    useAppStore.setState({ entries: [miraFeed] });
    s().openEdit('f1');
    s().setOngoing(); // "Still ongoing": the entry is replaced by a timer
    s().save();

    expect(s().entries).toHaveLength(0);
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].childId).toBe('localMira');
    await flush();
    // The server mirror is created under Mira, not under the selected child.
    expect(h.timerPushed[0]).toMatchObject({ childServerId: 1 });
  });
});

describe('the log sheet owns the child it is logging for', () => {
  // The sheet carries its own target, so the global selection moving underneath an
  // open draft is irrelevant. Reading the selection at save time re-aims the draft.
  const mira: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', serverId: 502, first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };

  beforeEach(() => {
    useAppStore.setState({ children: [mira, ivo], selectedChildId: 'c1' });
  });

  it('openSheet pins the selection as the sheet target', () => {
    s().openSheet('diaper');
    expect(s().sheetChildIds).toEqual(['c1']);
  });

  it('a fresh draft files against the sheet target, not a selection that moved under it', () => {
    // A warm notification tap for a sibling moves the selection with no action on the
    // switcher, and the sheet is a root overlay that survives the navigation.
    s().openSheet('diaper');
    useAppStore.setState({ selectedChildId: 'c2' });
    s().save();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].childId).toBe('c1');
  });

  it('setSheetChildren re-aims the draft without moving the global selection', () => {
    s().openSheet('diaper');
    s().setSheetChildren(['c2']);
    s().save();
    expect(s().entries[0].childId).toBe('c2');
    expect(s().selectedChildId).toBe('c1');
  });

  it('setSheetChildren ignores an empty list, so a draft can never lose its owner', () => {
    s().openSheet('diaper');
    s().setSheetChildren([]);
    expect(s().sheetChildIds).toEqual(['c1']);
  });

  it('openEdit pins the entry\'s own child, not the selection', () => {
    useAppStore.setState({
      entries: [{ id: 'f1', serverId: 11, childId: 'c2', tags: [], type: 'feeding', start: NOW - 30 * M, end: NOW - 10 * M, feedType: 'breast', method: 'left', amount: null }],
    });
    s().openEdit('f1');
    expect(s().sheetChildIds).toEqual(['c2']);
  });

  it('re-aiming an edit moves the record, server row and all', async () => {
    useAppStore.setState({
      entries: [{ id: 'f1', serverId: 11, childId: 'c1', tags: [], type: 'feeding', start: NOW - 30 * M, end: NOW - 10 * M, feedType: 'breast', method: 'left', amount: null }],
    });
    s().openEdit('f1');
    s().setSheetChildren(['c2']);
    s().save();

    expect(s().entries[0].childId).toBe('c2');
    await flush();
    // The PATCH is addressed to Ivo's server row: the entry really moves.
    expect(vi.mocked(updateEntryOnServer).mock.calls.at(-1)?.[2]).toBe(502);
  });

  it('openTimerEdit pins the timer\'s owner', () => {
    useAppStore.setState({
      timers: [{ id: 't1', childId: 'c2', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    expect(s().sheetChildIds).toEqual(['c2']);
  });

  it('closeSheet clears the target alongside the sheet itself', () => {
    s().openSheet('diaper');
    s().closeSheet();
    expect(s().sheetChildIds).toEqual([]);
  });

  it('expandMedicationLog keeps the target, since it replaces `sheet` wholesale', () => {
    // `sheet` is never spread, so a target living on it would silently reset here.
    // That is why the target is its own top-level field.
    s().openSheet('medication');
    s().setSheetChildren(['c2']);
    s().expandMedicationLog();
    expect(s().sheetChildIds).toEqual(['c2']);
  });

  it('a sheet opened without a seeded target still falls back to the selection', () => {
    // Nothing in the app opens a sheet this way, but an empty `sheetChildIds` has to
    // keep meaning "whoever the old rule picked".
    useAppStore.setState({ sheet: { type: 'diaper' }, sheetChildIds: [], te: { shape: 'point', tags: [], agoMin: 0 } });
    s().save();
    expect(s().entries[0].childId).toBe('c1');
  });
});

describe('re-aiming a bath sheet re-seeds the suggested wash', () => {
  // `wash` is the one child-scoped SEED the sheet computes at open (from that child's
  // own rhythm and bath history), so re-aiming has to move it: left behind, it offers
  // Mira's suggestion as Ivo's and the sheet saves it.
  const mira: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', serverId: 502, first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };
  // Bathed fully an hour ago, so the full-bath clock is reset and only a quick
  // wash is on the cards. Ivo has never been bathed, so a full bath is due.
  const miraBath: Entry = { id: 'b1', childId: 'c1', type: 'bath', time: NOW - 3600000, wash: 'full', tags: [] };

  beforeEach(() => {
    useAppStore.setState({ children: [mira, ivo], selectedChildId: 'c1', entries: [miraBath] });
  });

  it('follows a single-target re-aim', () => {
    s().openSheet('bath');
    expect(s().te.wash).toBe('quick');
    s().setSheetChildren(['c2']);
    expect(s().te.wash).toBe('full');
  });

  it('follows a collapse back to one child', () => {
    s().openSheet('bath');
    s().toggleSheetChild('c2');
    // Two targets have no single rhythm to read, so the shared value stands.
    expect(s().te.wash).toBe('quick');
    s().toggleSheetChild('c1');
    expect(s().te.wash).toBe('full');
  });

  it('never overwrites a wash the parent already chose', () => {
    // Both children suggest `full` here, so only the guard can keep the chosen `quick`.
    useAppStore.setState({ entries: [] });
    s().openSheet('bath');
    expect(s().te.wash).toBe('full');
    s().setWash('quick');
    s().setSheetChildren(['c2']);
    expect(s().te.wash).toBe('quick');
  });

  it('never re-seeds an EDIT, whose wash is the record\'s own', () => {
    // Re-aiming an edit moves the record; it must not rewrite what the record says.
    useAppStore.setState({ entries: [{ ...miraBath, wash: 'quick' }] });
    s().openEdit('b1');
    expect(s().te.wash).toBe('quick');
    s().setSheetChildren(['c2']);
    expect(s().te.wash).toBe('quick');
  });

  it('leaves other activities\' drafts alone', () => {
    s().openSheet('diaper');
    const before = s().te;
    s().setSheetChildren(['c2']);
    expect(s().te).toBe(before);
  });
});

describe('re-aiming a feeding sheet re-seeds what that child was last fed', () => {
  const mira: Child = { id: 'c1', first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };
  // Two genuinely different feeders, so all three seeds disagree and no coincidence can
  // pass: Mira takes the breast (last on the left), Ivo a bottle (no side at all).
  const miraFeed: Entry = { id: 'f1', childId: 'c1', type: 'feeding', start: NOW - 60 * M, end: NOW - 40 * M, feedType: 'breast', method: 'left', amount: null, tags: [] };
  const ivoFeed: Entry = { id: 'f2', childId: 'c2', type: 'feeding', start: NOW - 90 * M, end: NOW - 70 * M, feedType: 'formula', method: 'bottle', amount: 120, tags: [] };

  beforeEach(() => {
    useAppStore.setState({
      children: [mira, ivo],
      selectedChildId: 'c1',
      entries: [miraFeed, ivoFeed],
      lastFeed: { c1: { feedType: 'breast', method: 'left' }, c2: { feedType: 'formula', method: 'bottle' } },
    });
  });

  const seeds = () => {
    const { feedType, method, startSide } = s().te;
    return { feedType, method, startSide };
  };

  it('follows a single-target re-aim', () => {
    s().openSheet('feeding');
    expect(seeds()).toEqual({ feedType: 'breast', method: 'right', startSide: 'right' });
    s().setSheetChildren(['c2']);
    expect(seeds()).toEqual({ feedType: 'formula', method: 'bottle', startSide: 'left' });
  });

  it('follows a collapse back to one child', () => {
    s().openSheet('feeding');
    s().toggleSheetChild('c2');
    // Two targets have no single history to read, so the shared draft stands.
    expect(seeds()).toEqual({ feedType: 'breast', method: 'right', startSide: 'right' });
    s().toggleSheetChild('c1');
    expect(seeds()).toEqual({ feedType: 'formula', method: 'bottle', startSide: 'left' });
  });

  it('never overwrites seeds the parent already chose', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'solid' });
    s().setTE({ method: 'self' });
    s().setTE({ startSide: 'left' });
    s().setSheetChildren(['c2']);
    expect(seeds()).toEqual({ feedType: 'solid', method: 'self', startSide: 'left' });
  });

  it('still follows for the seeds the parent has NOT touched', () => {
    // Per field, not all-or-nothing: one deliberate choice must not freeze the rest.
    s().openSheet('feeding');
    s().setTE({ feedType: 'solid' });
    s().setSheetChildren(['c2']);
    expect(seeds()).toEqual({ feedType: 'solid', method: 'bottle', startSide: 'left' });
  });

  it('never re-seeds an EDIT, whose values are the record\'s own', () => {
    s().openEdit('f1');
    expect(seeds()).toEqual({ feedType: 'breast', method: 'left', startSide: undefined });
    s().setSheetChildren(['c2']);
    expect(seeds()).toEqual({ feedType: 'breast', method: 'left', startSide: undefined });
  });

  it('never re-seeds a timer-edit sheet, whose values are the timer\'s own', () => {
    // `tm.feedType`/`tm.method` are choices the parent made when they started the timer,
    // and nothing flags them as edited, so a re-seed would silently overwrite them. The
    // picker hides on a timer-edit sheet; the store holds the same rule anyway.
    useAppStore.setState({
      timers: [{ id: 't9', childId: 'c1', activity: 'feeding', name: 'Feed', start: NOW - 5 * M, saveAs: 'feeding', feedType: 'solid', method: 'self' }],
    });
    s().openTimerEdit('t9');
    expect(seeds()).toEqual({ feedType: 'solid', method: 'self', startSide: 'right' });
    s().setSheetChildren(['c2']);
    expect(seeds()).toEqual({ feedType: 'solid', method: 'self', startSide: 'right' });
  });

  it('replaces a stale amount when the re-seed crosses the volume/level line', () => {
    // Mira's seeds put the draft on the intake scale, Ivo's on millilitres. An
    // intake of 3 is not 3 ml, so Ivo's own last bottle takes its place.
    s().openSheet('feeding');
    s().setTE({ amount: 3 });
    s().setSheetChildren(['c2']);
    expect(s().te.amount).toBe(120);
  });

  it('drops a stale amount when the re-seed crosses the liquid/solid line', () => {
    // Switching from a liquid feeder to a solid feeder (or back) changes units
    // (ml <-> g, fl oz <-> oz), so the draft amount must not carry across.
    useAppStore.setState({
      entries: [],
      lastFeed: { c1: { feedType: 'formula', method: 'bottle' }, c2: { feedType: 'solid', method: 'self' } },
    });
    s().openSheet('feeding');
    s().setTE({ amount: 120 });
    s().setSheetChildren(['c2']);
    expect(s().te.feedType).toBe('solid');
    expect(s().te.amount).toBeUndefined();

    // And the reverse direction: solid -> liquid.
    s().setTE({ amount: 60 });
    s().setSheetChildren(['c1']);
    expect(s().te.feedType).toBe('formula');
    expect(s().te.amount).toBeUndefined();
  });

  it('keeps the amount when re-aiming between two solid-fed siblings', () => {
    useAppStore.setState({
      entries: [],
      lastFeed: { c1: { feedType: 'solid', method: 'parent' }, c2: { feedType: 'solid', method: 'self' } },
    });
    s().openSheet('feeding');
    s().setTE({ amount: 50 });
    s().setSheetChildren(['c2']);
    expect(s().te.method).toBe('self');
    expect(s().te.amount).toBe(50);
  });
});

describe('logging for more than one child at once', () => {
  // "Log for both": one INDEPENDENT entry per target child, each separately
  // editable and deletable afterwards. No link field, no group id.
  const mira: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 200 * 86400000, color: '#fff' };
  const ivo: Child = { id: 'c2', serverId: 502, first: 'Ivo', last: 'O', birth: NOW - 200 * 86400000, color: '#eee' };

  beforeEach(() => {
    useAppStore.setState({ children: [mira, ivo], selectedChildId: 'c1' });
  });

  const bothDiapers = () => {
    s().openSheet('diaper');
    s().toggleSheetChild('c2');
    s().save();
  };

  it('toggleSheetChild adds a second target and takes it away again', () => {
    s().openSheet('diaper');
    s().toggleSheetChild('c2');
    expect(s().sheetChildIds).toEqual(['c1', 'c2']);
    s().toggleSheetChild('c2');
    expect(s().sheetChildIds).toEqual(['c1']);
  });

  it('toggleSheetChild refuses to untoggle the last target', () => {
    s().openSheet('diaper');
    s().toggleSheetChild('c1');
    expect(s().sheetChildIds).toEqual(['c1']);
  });

  it('toggleSheetChild refuses a child the picker could never have offered', () => {
    // An expecting child added as a target would fan out invisibly: no chip would
    // show it, so nothing could take it back off again.
    useAppStore.setState({ children: [mira, { ...ivo, serverId: undefined, expected: true }] });
    s().openSheet('diaper');
    s().toggleSheetChild('c2');
    expect(s().sheetChildIds).toEqual(['c1']);
  });

  it('toggleSheetChild refuses an id that names nobody', () => {
    s().openSheet('diaper');
    s().toggleSheetChild('ghost');
    expect(s().sheetChildIds).toEqual(['c1']);
  });

  it('writes one entry per target child', () => {
    bothDiapers();
    expect(s().entries).toHaveLength(2);
    expect(s().entries.map((e) => e.childId).sort()).toEqual(['c1', 'c2']);
  });

  it('gives each entry its OWN id', () => {
    // Sharing one id makes everything id-keyed (edit, delete, undo) hit both.
    bothDiapers();
    const ids = s().entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('leaves the entries independent: deleting one keeps the other', () => {
    bothDiapers();
    s().deleteEntry(s().entries[0].id);
    expect(s().entries).toHaveLength(1);
  });

  it('pushes each entry to its own child\'s server row', async () => {
    bothDiapers();
    await flush();
    expect(h.pushed).toHaveLength(2);
    expect([...(h.pushedChildServerIds as number[])].sort()).toEqual([501, 502]);
  });

  it('queues the whole batch in ONE write while offline', async () => {
    useAppStore.setState({ offline: true });
    bothDiapers();
    await flush();
    // One batched call, not one per child: see `enqueueEntries` for the
    // load-modify-save race that turns the difference into a lost entry.
    expect(vi.mocked(enqueueEntries)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(enqueueEntry)).not.toHaveBeenCalled();
    expect(h.q).toHaveLength(2);
    expect(s().queueCount).toBe(2);
    expect(s().queuedIds).toHaveLength(2);
  });

  it('writes ONE lastFeed draft, filed under every child it was logged for', () => {
    s().openSheet('feeding');
    s().toggleSheetChild('c2');
    s().setTE({ feedType: 'formula', method: 'bottle' });
    s().save();
    expect(s().entries).toHaveLength(2);
    expect(s().lastFeed).toEqual({
      c1: { feedType: 'formula', method: 'bottle' },
      c2: { feedType: 'formula', method: 'bottle' },
    });
  });

  it('leaves an untargeted sibling\'s prefill alone', () => {
    useAppStore.setState({ lastFeed: { c2: { feedType: 'solid', method: 'self' } } });
    s().openSheet('feeding');
    s().setTE({ feedType: 'formula', method: 'bottle' });
    s().save();
    expect(s().lastFeed).toEqual({
      c1: { feedType: 'formula', method: 'bottle' },
      c2: { feedType: 'solid', method: 'self' },
    });
  });

  it('starts one live timer per target child', () => {
    s().openSheet('sleep');
    s().toggleSheetChild('c2');
    s().setOngoing();
    s().save();
    expect(s().entries).toHaveLength(0);
    expect(s().timers).toHaveLength(2);
    expect(s().timers.map((tm) => tm.childId).sort()).toEqual(['c1', 'c2']);
    expect(new Set(s().timers.map((tm) => tm.id)).size).toBe(2);
  });

  it('never fans out an EDIT, even with several targets sitting in state', () => {
    // Multi-select is create-only: an edit moves ONE record, and letting it add
    // a child would silently mint a sibling copy of an existing entry.
    useAppStore.setState({
      entries: [{ id: 'f1', serverId: 11, childId: 'c1', tags: [], type: 'feeding', start: NOW - 30 * M, end: NOW - 10 * M, feedType: 'breast', method: 'left', amount: null }],
    });
    s().openEdit('f1');
    useAppStore.setState({ sheetChildIds: ['c1', 'c2'] });
    s().save();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].childId).toBe('c1');
  });

  it('never fans out a timer stop', () => {
    // A timer stop belongs to whoever started the timer, and there is one of it.
    useAppStore.setState({
      timers: [{ id: 't1', childId: 'c1', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    useAppStore.setState({ sheetChildIds: ['c1', 'c2'] });
    s().setTimerLasted(40);
    s().save();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].childId).toBe('c1');
  });

  it('refuses to fan out an activity off the allow-list', () => {
    // Duplicating a pumping session double-counts the milk in every aggregate.
    s().openSheet('pumping');
    useAppStore.setState({ sheetChildIds: ['c1', 'c2'] });
    s().save();
    expect(s().entries).toHaveLength(1);
    expect(s().entries[0].childId).toBe('c1');
  });

  it('routes a mixed batch per child: a withheld sibling stays local', async () => {
    // `commitWrites` routes each entry on its OWN child, so a batch genuinely takes
    // several paths at once. The target is set directly rather than through the picker,
    // which refuses an expecting child: the subject here is the write path.
    useAppStore.setState({ children: [mira, { ...ivo, serverId: undefined, expected: true }] });
    s().openSheet('diaper');
    useAppStore.setState({ sheetChildIds: ['c1', 'c2'] });
    s().save();
    await flush();
    expect(s().entries).toHaveLength(2);
    expect(s().entries.find((e) => e.childId === 'c2')?.heldBack).toBe(true);
    expect(h.pushed).toHaveLength(1);
    expect(h.pushedChildServerIds).toEqual([501]);
  });
});

describe('editing a still-queued entry rewrites its queued copy', () => {
  // The offline write queue file is what `flushQueue` pushes, and it never consults
  // `entries`. An edit that only updates the in-memory copy leaves the stale pre-edit
  // version on file: the reconnect flush POSTs that, and the next refresh() drops the
  // local edit for the server's row.

  it('save() rewrites the queued copy in place, same position, and re-mirrors the queue', async () => {
    useAppStore.setState({ offline: true });
    s().openSheet('note');
    s().setTE({ noteText: 'first wrods' });
    s().save();
    await flush();
    expect(h.q).toHaveLength(1);
    const id = (h.q[0] as Entry).id;
    // A second write queued behind it makes "in place" observable as position: a
    // remove-and-append rewrite would move the edit to the back of the upload.
    const later: Entry = { id: 'q-later', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    h.q = [...h.q, later];

    s().openEdit(id);
    s().setTE({ noteText: 'first words' });
    s().save();
    await flush();

    expect(h.q).toHaveLength(2);
    expect(h.q[0]).toMatchObject({ id, type: 'note', text: 'first words' });
    expect((h.q[1] as Entry).id).toBe('q-later');
    // Refreshed from the rewritten file, so History's markers and the banner
    // count stay truthful.
    expect(s().queuedIds).toEqual([id, 'q-later']);
    expect(s().queueCount).toBe(2);
  });

  it('a reconnect flush pushes the edited payload, not the stale pre-edit copy', async () => {
    useAppStore.setState({ offline: true, children: [SYNCED_C1] });
    s().openSheet('note');
    s().setTE({ noteText: 'fed at teh wrong time' });
    s().save();
    await flush();
    const id = (h.q[0] as Entry).id;

    s().openEdit(id);
    s().setTE({ noteText: 'fed at the right time' });
    s().save();
    await flush();

    useAppStore.setState({ offline: false });
    await s().flushQueue();

    expect(h.pushed).toHaveLength(1);
    expect(h.pushed[0]).toMatchObject({ id, text: 'fed at the right time' });
    expect(h.q).toHaveLength(0);
  });

  it('editing an entry that is NOT queued leaves the queue file untouched', async () => {
    useAppStore.setState({
      children: [SYNCED_C1],
      entries: [
        { id: 'feeding-1', serverId: 1, childId: 'c1', type: 'feeding', start: NOW - 30 * M, end: NOW - 10 * M, feedType: 'breast', method: 'left', amount: null, tags: [] },
      ],
    });
    const other: Entry = { id: 'q-other', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    h.q = [other];
    useAppStore.setState({ queueCount: 1, queuedIds: ['q-other'] });

    s().openEdit('feeding-1');
    s().setTE({ method: 'right' });
    s().save();
    await flush();

    expect(h.q).toEqual([other]);
    expect(s().queuedIds).toEqual(['q-other']);
    expect(s().queueCount).toBe(1);
    expect(h.updated).toHaveLength(1);
  });

  it('editMilestone on a queued milestone rewrites the queued copy too', async () => {
    useAppStore.setState({ offline: true });
    s().logMilestone('first-steps', NOW - 10 * M, 'wobbly');
    await flush();
    expect(h.q).toHaveLength(1);
    const id = (h.q[0] as Entry).id;

    s().editMilestone(id, NOW - 5 * M, 'three steady steps');
    await flush();

    expect(h.q).toHaveLength(1);
    expect(h.q[0]).toMatchObject({ id, type: 'milestone', time: NOW - 5 * M, note: 'three steady steps' });
  });
});

describe('"Still ongoing" on a logged entry converts it into a live timer', () => {
  // A finished entry the user marks as still running is not an entry any more, so it
  // must be removed and replaced by a running timer. Patching it to `end: null` is not a
  // timer at all: the API client pushes that as a ZERO-LENGTH record (`end: entry.end ??
  // start`) that the next refresh copies back over the local one.
  const sleepEntry = (over: Partial<Extract<Entry, { type: 'sleep' }>> = {}): Entry => ({
    id: 'sleep-1',
    serverId: 7,
    childId: 'c1',
    type: 'sleep',
    start: NOW - 90 * M,
    end: NOW - 30 * M,
    nap: true,
    tags: [],
    ...over,
  });

  beforeEach(() => {
    useAppStore.setState({ children: [SYNCED_C1] });
  });

  const convert = (id: string) => {
    s().openEdit(id);
    s().setOngoing();
    s().save();
  };

  it('removes the entry and starts a timer instead of writing a fake-ongoing entry', () => {
    useAppStore.setState({ entries: [sleepEntry()] });
    convert('sleep-1');
    expect(s().entries).toHaveLength(0); // no `end: null` entry left behind
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].saveAs).toBe('sleep');
    expect(s().timers[0].start).toBe(NOW - 90 * M);
    expect(s().sheet).toBeNull();
    expect(s().editingId).toBeNull();
  });

  it('carries the entry\'s settings onto the timer, not just its start', () => {
    useAppStore.setState({
      entries: [
        {
          id: 'feed-1',
          serverId: 8,
          childId: 'c1',
          type: 'feeding',
          start: NOW - 20 * M,
          end: NOW - 5 * M,
          feedType: 'breast',
          method: 'both',
          amount: 2,
          notes: 'sleepy latch',
          tags: ['right', 'Fussy'],
        },
      ],
    });
    convert('feed-1');
    const tm = s().timers[0];
    expect(tm.feedType).toBe('breast');
    expect(tm.method).toBe('both');
    expect(tm.startSide).toBe('right');
    expect(tm.amount).toBe(2);
    expect(tm.notes).toBe('sleepy latch');
    expect(tm.tags).toEqual(['right', 'Fussy']);
  });

  it('keeps a sleep nap flag and a tummy milestone', () => {
    useAppStore.setState({ entries: [sleepEntry({ nap: false })] });
    convert('sleep-1');
    expect(s().timers[0].nap).toBe(false);

    useAppStore.setState({
      entries: [{ id: 'tt-1', childId: 'c1', type: 'tummy', start: NOW - 8 * M, end: NOW - 2 * M, milestone: 'rolled over', tags: [] }],
      timers: [],
    });
    convert('tt-1');
    expect(s().timers[0].milestone).toBe('rolled over');
  });

  it('deletes the entry on the server and creates the timer there', async () => {
    useAppStore.setState({ entries: [sleepEntry()] });
    convert('sleep-1');
    await flush();
    expect(h.deleted).toEqual([{ type: 'sleep', id: 7 }]);
    expect(h.timerPushed).toHaveLength(1);
    expect(h.updated).toHaveLength(0); // never patched into a fake-ongoing entry
  });

  it('undo restores the entry AND discards the new timer (never both)', async () => {
    useAppStore.setState({ entries: [sleepEntry(), { id: 'other', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }] });
    convert('sleep-1');
    await flush();
    expect(s().toastAction?.label).toBe('Undo');

    s().toastAction?.run();
    expect(s().timers).toHaveLength(0);
    expect(s().entries.map((e) => e.id)).toEqual(['sleep-1', 'other']);
    await flush();
    expect(h.pushed).toHaveLength(1);
    expect(h.timerDeleted).toEqual([555]);
  });

  it('keeps the entry\'s original start when only the END was nudged in the same sheet session', () => {
    // `openEdit` leaves the start DERIVED (end minus lasted), so nudging the end
    // silently slides it. The recorded start is the only exact answer.
    useAppStore.setState({ entries: [sleepEntry()] });
    s().openEdit('sleep-1');
    s().setEndedAbs(NOW - 5 * M); // user fiddles with the end first
    s().setOngoing();
    expect(s().te.startAbs).toBe(NOW - 90 * M);
    s().save();
    expect(s().timers[0].start).toBe(NOW - 90 * M);
  });

  it('keeps the original start when the DURATION was nudged', () => {
    useAppStore.setState({ entries: [sleepEntry()] });
    s().openEdit('sleep-1');
    s().setLasted(15);
    s().setOngoing();
    s().save();
    expect(s().timers[0].start).toBe(NOW - 90 * M);
  });

  it('honours a start the user edited themselves', () => {
    useAppStore.setState({ entries: [sleepEntry()] });
    s().openEdit('sleep-1');
    s().setStartedAt(NOW - 200 * M);
    s().setOngoing();
    s().save();
    expect(s().timers[0].start).toBe(NOW - 200 * M);
  });

  it('preserves a days-old start', () => {
    useAppStore.setState({ entries: [sleepEntry({ start: NOW - 3 * 24 * 60 * M, end: NOW - 3 * 24 * 60 * M + 30 * M })] });
    convert('sleep-1');
    expect(s().timers[0].start).toBe(NOW - 3 * 24 * 60 * M);
  });

  it('clamps a start in the future to now', () => {
    useAppStore.setState({ entries: [sleepEntry()] });
    s().openEdit('sleep-1');
    s().setStartedAt(NOW + 10 * M);
    s().setOngoing();
    s().save();
    expect(s().timers[0].start).toBe(NOW);
  });

  it('the timer belongs to the entry\'s child, not the selected one', () => {
    useAppStore.setState({
      children: [SYNCED_C1, { id: 'c2', serverId: 502, first: 'Ivo', last: 'O', birth: NOW - 400 * 86400000, color: '#abc' }],
      entries: [sleepEntry({ childId: 'c2' })],
      selectedChildId: 'c1',
    });
    convert('sleep-1');
    expect(s().timers[0].childId).toBe('c2');
  });

  it('never converts a point entry', () => {
    useAppStore.setState({
      entries: [{ id: 'd1', serverId: 9, childId: 'c1', type: 'diaper', time: NOW - 20 * M, wet: true, solid: false, color: null, tags: [] }],
    });
    s().openEdit('d1');
    s().setOngoing(); // the flag exists on the shared draft; a point must ignore it
    s().save();
    expect(s().timers).toHaveLength(0);
    expect(s().entries).toHaveLength(1);
  });

  it('scrubs the offline write queue so the entry does not resurrect on reconnect', async () => {
    useAppStore.setState({ offline: true });
    s().openSheet('sleep');
    s().setLasted(30);
    s().save(); // created offline: queued, no serverId
    await flush();
    expect(h.q).toHaveLength(1);
    const id = s().entries[0].id;

    convert(id);
    await flush();
    expect(h.q).toHaveLength(0);
    expect(s().queueCount).toBe(0);

    // ...and a reconnect flush must not re-create it alongside the timer.
    useAppStore.setState({ offline: false });
    await s().flushQueue();
    expect(h.pushed).toHaveLength(0);
    expect(s().entries).toHaveLength(0);
    expect(s().timers).toHaveLength(1);
  });

  it('undo puts a scrubbed queued entry back on the queue', async () => {
    useAppStore.setState({ offline: true });
    s().openSheet('sleep');
    s().setLasted(30);
    s().save();
    await flush();
    const id = s().entries[0].id;

    convert(id);
    await flush();
    expect(h.q).toHaveLength(0);

    s().toastAction?.run();
    await flush();
    expect(s().entries).toHaveLength(1);
    expect(h.q).toHaveLength(1);
  });

  it('cleans up the orphan when the entry\'s create POST lands after the conversion', async () => {
    // commitWrite's push is fire-and-forget: converting before it resolves leaves
    // serverId null, so no delete goes out at conversion time.
    s().openSheet('sleep');
    s().setLasted(30);
    s().save(); // POST in flight, serverId not stamped yet
    const id = s().entries[0].id;
    expect(s().entries[0].serverId).toBeUndefined();

    convert(id);
    await flush();
    expect(h.deleted).toEqual([{ type: 'sleep', id: 999 }]);
    expect(s().entries).toHaveLength(0);
  });

  it('records a pending delete op when converting offline', async () => {
    useAppStore.setState({ entries: [sleepEntry()], offline: true });
    convert('sleep-1');
    await flush();
    expect(h.deleted).toHaveLength(0);
    expect(h.pendingOps).toEqual([{ op: 'delete', entity: 'entry', entryType: 'sleep', serverId: 7 }]);
  });
});

describe('measurements', () => {
  // Ordinary server-mode measurement create/update needs 'c1' synced; the offline
  // tests below key off the measurement's own serverId instead.
  beforeEach(() => {
    useAppStore.setState({ children: [SYNCED_C1] });
  });

  it('saveMeasurement creates and pushes', async () => {
    s().openMeasurement('weight');
    s().saveMeasurement(5.5, NOW);
    expect(s().measurements).toHaveLength(1);
    expect(s().measurements[0].kind).toBe('weight');
    expect(s().measurements[0].value).toBe(5.5);
    await flush();
    expect(h.measPushed).toHaveLength(1);
  });

  it('edit + delete a measurement', async () => {
    useAppStore.setState({
      measurements: [{ id: 'weight-1', serverId: 1, childId: 'c1', kind: 'weight', value: 5.0, date: NOW }],
    });
    s().openEditMeasurement('weight-1');
    s().saveMeasurement(6.0, NOW);
    expect(s().measurements[0].value).toBe(6.0);
    await flush();
    expect(h.measUpdated).toHaveLength(1);

    s().deleteMeasurement('weight-1');
    expect(s().measurements).toHaveLength(0);
    await flush();
    expect(h.measDeleted).toHaveLength(1);
  });

  it('offline edit of a synced measurement records an update pending op instead of pushing', async () => {
    useAppStore.setState({
      offline: true,
      measurements: [{ id: 'weight-1', serverId: 1, childId: 'c1', kind: 'weight', value: 5.0, date: NOW }],
    });
    s().openEditMeasurement('weight-1');
    s().saveMeasurement(6.0, NOW);
    await flush();
    expect(h.measUpdated).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(1);
    expect(h.pendingOps[0]).toMatchObject({ op: 'update', entity: 'measurement' });
    expect((h.pendingOps[0] as { payload: Measurement }).payload.id).toBe('weight-1');
  });

  it('offline delete of a synced measurement records a delete pending op and still removes locally', async () => {
    useAppStore.setState({
      offline: true,
      measurements: [{ id: 'weight-1', serverId: 1, childId: 'c1', kind: 'weight', value: 5.0, date: NOW }],
    });
    s().deleteMeasurement('weight-1');
    expect(s().measurements).toHaveLength(0);
    await flush();
    expect(h.measDeleted).toHaveLength(0);
    expect(h.pendingOps).toEqual([{ op: 'delete', entity: 'measurement', kind: 'weight', serverId: 1 }]);
  });
});

describe('milestone sheet', () => {
  it('openMilestone opens the sheet in log mode for a catalog key', () => {
    s().openMilestone('lifts-head');
    expect(s().milestoneSheet).toEqual({ mode: 'log', key: 'lifts-head' });
  });

  it('openEditMilestone opens the sheet in edit mode for a logged milestone entry', () => {
    useAppStore.setState({
      entries: [{ id: 'm1', childId: 'c1', type: 'milestone', key: 'lifts-head', time: NOW, text: 'Lifts head', tags: [] }],
    });
    s().openEditMilestone('m1');
    expect(s().milestoneSheet).toEqual({ mode: 'edit', id: 'm1' });
  });

  it('openEditMilestone ignores a missing or non-milestone entry', () => {
    s().openEditMilestone('nope');
    expect(s().milestoneSheet).toBeNull();
  });

  it('closeMilestoneSheet clears the sheet', () => {
    s().openMilestone('lifts-head');
    s().closeMilestoneSheet();
    expect(s().milestoneSheet).toBeNull();
  });
});

describe('children', () => {
  it('saveChild creates, auto-selects, and pushes; keeps the local id and stamps serverId instead of rewriting it', async () => {
    s().openAddChild();
    expect(s().childSheet).toBe(true);
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW - 30 * 86400000 });

    expect(s().children).toHaveLength(2);
    const created = s().children[1];
    expect(created.first).toBe('Nova');
    expect(created.last).toBe('O');
    expect(created.birth).toBe(NOW - 30 * 86400000);
    expect(created.id).toMatch(/^child\d+$/);
    expect(s().selectedChildId).toBe(created.id);
    expect(s().childSheet).toBe(false);
    expect(s().editingChildId).toBeNull();
    expect(s().showChildSwitcher).toBe(false);

    const localId = created.id;
    await flush();
    expect(h.childPushed).toHaveLength(1);
    // The local id is NOT rewritten to the server id: entries and measurements
    // reference it, and rewriting it orphans them.
    expect(s().children[1].id).toBe(localId);
    expect(s().selectedChildId).toBe(localId);
    // serverId is stamped instead, so update/delete/sync recognise it before the
    // next refresh.
    expect(s().children[1].serverId).toBe(777);
    // Baby Buddy keys the child endpoints by slug, so without stamping it from the
    // create response a child made this session cannot be renamed or deleted.
    expect(s().children[1].slug).toBe(SERVER_SLUG);
  });

  it('a child created online can immediately be deleted on the server (no resurrection)', async () => {
    // saveChild must stamp serverId AND slug on create, else deleteChild either removes
    // the child locally only (serverId gate) or addresses it by an id Baby Buddy 404s
    // on, and it reappears on the next refresh.
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW });
    await flush();
    const created = s().children[1];
    expect(created.serverId).toBe(777);

    h.childDeleted = [];
    void s().deleteChild(created.id);
    // The whole child goes to the server delete, carrying the slug it is keyed by.
    expect(h.childDeleted).toEqual([expect.objectContaining({ serverId: 777, slug: SERVER_SLUG })]);
    expect(s().children.find((c) => c.id === created.id)).toBeUndefined();
  });

  it('renaming a child re-stamps the slug, which Baby Buddy moves with the name', async () => {
    // The slug is derived from the name server-side, so a rename changes it. Holding
    // the OLD slug 404s the next rename or delete, resurrecting the child.
    useAppStore.setState({
      children: [{ id: 'c1', serverId: 5, first: 'Mira', last: 'D', birth: NOW, color: '#fff', slug: 'mira-d' }],
      selectedChildId: 'c1',
    });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mirabel', last: 'D', birth: NOW });
    await flush();

    expect(s().children[0].slug).toBe('mirabel-slug');
  });

  it('saveChild picks a tint no sibling wears, not one keyed to the list length', async () => {
    // The shape deleting the middle of three children leaves behind: picking by
    // `children.length` would hand out CHILD_COLORS[2] a second time.
    useAppStore.setState({
      children: [
        { id: 'c1', first: 'Mira', last: 'O', birth: NOW, color: CHILD_COLORS[0] },
        { id: 'c3', first: 'Theo', last: 'O', birth: NOW, color: CHILD_COLORS[2] },
      ],
    });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW });
    await flush();

    expect(s().children.at(-1)?.color).toBe(CHILD_COLORS[1]);
  });

  it('saveChild creating a new child resets the insights cache (auto-select mirrors selectChild)', () => {
    useAppStore.setState({ insightsLoaded: true, insightsEntries: [{ id: 'x' } as any], insightsError: true });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW - 30 * 86400000 });

    const created = s().children[1];
    expect(s().selectedChildId).toBe(created.id);
    expect(s().insightsLoaded).toBe(false);
    expect(s().insightsEntries).toEqual([]);
    expect(s().insightsError).toBe(false);
  });

  it('saveChild while editing updates the existing child in place and calls updateChild', async () => {
    s().openEditChild('c1');
    expect(s().editingChildId).toBe('c1');
    s().saveChild({ first: 'Mira', last: 'Updated', birth: NOW - 100 * 86400000 });

    expect(s().children).toHaveLength(1);
    expect(s().children[0]).toMatchObject({ id: 'c1', first: 'Mira', last: 'Updated', birth: NOW - 100 * 86400000 });
    expect(s().childSheet).toBe(false);
    expect(s().editingChildId).toBeNull();

    await flush();
    expect(h.childUpdated).toHaveLength(1);
    expect(h.childPushed).toHaveLength(0);
  });

  describe('gender (a `gender`-tagged note, since Baby Buddy Child has no such field)', () => {
    it('stores the gender on the child and writes the note when it changes', async () => {
      useAppStore.setState({ children: [SYNCED_C1] });
      s().openEditChild('c1');
      s().saveChild({ first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, gender: 'girl' });
      expect(s().children[0].gender).toBe('girl');
      await flush();
      expect(h.genderWritten).toEqual([{ childServerId: 501, gender: 'girl' }]);
    });

    it('writes nothing when the gender is unchanged by an edit', async () => {
      useAppStore.setState({ children: [{ ...SYNCED_C1, gender: 'girl' }] });
      s().openEditChild('c1');
      s().saveChild({ first: 'Mira', last: 'Renamed', birth: NOW - 90 * 86400000, gender: 'girl' });
      await flush();
      expect(h.genderWritten).toHaveLength(0);
      // The rename itself still goes out.
      expect(h.childUpdated).toHaveLength(1);
    });

    it('clears the gender, which deletes the note server-side', async () => {
      useAppStore.setState({ children: [{ ...SYNCED_C1, gender: 'girl' }] });
      s().openEditChild('c1');
      s().saveChild({ first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 });
      expect(s().children[0].gender).toBeUndefined();
      await flush();
      expect(h.genderWritten).toEqual([{ childServerId: 501, gender: undefined }]);
    });

    it('writes a new child\'s gender only once the POST has produced a server id', async () => {
      s().saveChild({ first: 'Nova', last: 'O', birth: NOW - 30 * 86400000, gender: 'boy' });
      const created = s().children[s().children.length - 1];
      expect(created.gender).toBe('boy');
      // The note references the child by SERVER id, so nothing is written until
      // pushChildToServer resolves with one.
      await flush();
      expect(h.genderWritten).toEqual([{ childServerId: 777, gender: 'boy' }]);
    });

    it('does not write a gender note for a child created with no gender', async () => {
      s().saveChild({ first: 'Nova', last: 'O', birth: NOW - 30 * 86400000 });
      await flush();
      expect(h.genderWritten).toHaveLength(0);
    });

    it('a failed gender write leaves the local value in place (offline-first)', async () => {
      h.genderWriteFails = true;
      useAppStore.setState({ children: [SYNCED_C1] });
      s().openEditChild('c1');
      s().saveChild({ first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, gender: 'girl' });
      await flush();
      expect(s().children[0].gender).toBe('girl');
    });

    it('replays a queued offline gender change through the child update op', async () => {
      useAppStore.setState({
        offline: true,
        children: [{ ...SYNCED_C1, gender: undefined }],
      });
      s().openEditChild('c1');
      s().saveChild({ first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, gender: 'boy' });
      await flush();
      expect(h.genderWritten).toHaveLength(0);
      expect(h.pendingOps).toContainEqual({
        op: 'update',
        entity: 'child',
        payload: expect.objectContaining({ gender: 'boy' }),
      });

      useAppStore.setState({ offline: false });
      await s().flushPendingOps();
      expect(h.genderWritten).toEqual([{ childServerId: 501, gender: 'boy' }]);
    });

    it('re-queues the child op when the gender write fails, so the change is retried', async () => {
      h.pendingOps = [
        { op: 'update', entity: 'child', payload: { ...SYNCED_C1, gender: 'girl' } },
      ];
      h.genderWriteFails = true;
      await s().flushPendingOps();
      expect(h.pendingOps).toHaveLength(1);
    });
  });

  it('offline edit of a synced child records an update pending op instead of pushing', async () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
    });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'Updated', birth: NOW - 100 * 86400000 });

    expect(s().children[0].last).toBe('Updated');
    await flush();
    expect(h.childUpdated).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(1);
    expect(h.pendingOps[0]).toMatchObject({ op: 'update', entity: 'child' });
    expect((h.pendingOps[0] as { payload: Child }).payload.id).toBe('c1');
  });

  it('online edit of a synced child does NOT record a pending op', async () => {
    useAppStore.setState({
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
    });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'Updated', birth: NOW - 100 * 86400000 });
    await flush();
    expect(h.childUpdated).toHaveLength(1);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('offline edit of a NOT-yet-synced child (no serverId) records no pending op (its create is still pending)', async () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'localOnly', first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
    });
    s().openEditChild('localOnly');
    s().saveChild({ first: 'Mira', last: 'Updated', birth: NOW - 100 * 86400000 });
    await flush();
    expect(h.pendingOps).toHaveLength(0);
  });

  it('saveChild create with a photo sets picture optimistically, then swaps in the server URL', async () => {
    const photo = { uri: 'file:///tmp/pick.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo } });

    expect(s().children[1].picture).toBe('file:///tmp/pick.jpg');
    await flush();
    expect(h.childPushChange[0]).toEqual({ kind: 'set', photo });
    expect(s().children[1].picture).toBe(SERVER_PIC);
  });

  it('saveChild edit with a photo swaps the local URI for the server URL', async () => {
    const photo = { uri: 'file:///tmp/e.jpg', name: 'e.jpg', type: 'image/jpeg', durable: true };
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: '', birth: NOW, photo: { kind: 'set', photo } });

    expect(s().children[0].picture).toBe('file:///tmp/e.jpg');
    await flush();
    expect(h.childUpdateChange[0]).toEqual({ kind: 'set', photo });
    expect(s().children[0].picture).toBe(SERVER_PIC);
  });

  it('saveChild edit with remove clears the picture and passes a remove change', async () => {
    useAppStore.setState((st) => ({ children: st.children.map((c) => ({ ...c, picture: 'file:///old.jpg' })) }));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: '', birth: NOW, photo: { kind: 'remove' } });

    expect(s().children[0].picture).toBeNull();
    await flush();
    expect(h.childUpdateChange[0]).toEqual({ kind: 'remove' });
  });

  it('saveChild edit with no photo change leaves the existing picture untouched', async () => {
    useAppStore.setState((st) => ({ children: st.children.map((c) => ({ ...c, picture: 'file:///keep.jpg' })) }));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: '', birth: NOW });

    expect(s().children[0].picture).toBe('file:///keep.jpg');
    await flush();
    expect(h.childUpdateChange[0]).toEqual({ kind: 'none' });
  });

  // An online edit is not queued anywhere (only an OFFLINE one records a pending op),
  // so a failure here is lost work. Swallowing the rejection leaves the sheet closed
  // on an "Updated" toast that is not true.
  it('a failed child update says so instead of leaving the success toast standing', async () => {
    useAppStore.setState({ children: [SYNCED_C1], toast: null });
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new Error('net'));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'Renamed', birth: NOW });

    expect(s().toast).toBe('Updated'); // optimistic, before the round trip
    await flush();
    expect(s().toast).toBe('Could not save Mira');
  });

  // The create twin of the case above. The local child survives a failed POST and the
  // next flush retries it, but a photo picked in the same save does not ride that retry
  // (`buildUploadDeps` pushes children with no PhotoChange), so the failure costs.
  it('a failed child create says so instead of leaving the success toast standing', async () => {
    vi.mocked(pushChildToServer).mockRejectedValueOnce(new Error('net'));
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW });

    expect(s().toast).toBe('Saved'); // optimistic, before the round trip
    await flush();
    expect(s().toast).toBe('Could not save Nova');
  });

  it('a photo PATCH that stores nothing leaves the local URI standing on the response', async () => {
    // A 200 carrying `picture: null` for a photo we just uploaded means the server did
    // not store it, and trusting it destroys the one copy we still have. Only the
    // response is guarded: `reconcileChildren` takes the server's `picture` wholesale,
    // so the next refresh blanks it, but the avatar survives until then.
    vi.mocked(updateChildOnServer).mockResolvedValueOnce({ picture: null, slug: SERVER_SLUG });
    const photo = { uri: 'file:///tmp/e.jpg', name: 'e.jpg', type: 'image/jpeg', durable: true };
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: '', birth: NOW, photo: { kind: 'set', photo } });

    await flush();
    expect(s().children[0].picture).toBe('file:///tmp/e.jpg');
  });

  it('a remove still clears the picture on the server response (null is the wanted value there)', async () => {
    // The other half of the case above: on a remove, `null` is the answer, not a
    // missing one, so it must NOT fall back to the local URI.
    useAppStore.setState((st) => ({ children: st.children.map((c) => ({ ...c, picture: 'file:///old.jpg' })) }));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: '', birth: NOW, photo: { kind: 'remove' } });

    await flush();
    expect(s().children[0].picture).toBeNull();
  });

  it('demo mode: create stays local, no server push', async () => {
    useAppStore.setState({ connection: { mode: 'local' } });
    s().openAddChild();
    s().saveChild({ first: 'Demo', last: '', birth: NOW });
    expect(s().children).toHaveLength(2);
    await flush();
    expect(h.childPushed).toHaveLength(0);
  });

  it('offline: create stays local, no server push', async () => {
    useAppStore.setState({ offline: true });
    s().openAddChild();
    s().saveChild({ first: 'Offline', last: '', birth: NOW });
    expect(s().children).toHaveLength(2);
    await flush();
    expect(h.childPushed).toHaveLength(0);
  });

  it('closeChildSheet clears both childSheet and editingChildId', () => {
    s().openEditChild('c1');
    s().closeChildSheet();
    expect(s().childSheet).toBe(false);
    expect(s().editingChildId).toBeNull();
  });
});

describe('deleteChild', () => {
  // A server-backed child carries a numeric `serverId` (the stable local `id` is
  // server-independent). Mirror that: `serverId = Number(id)`.
  const serverChild = (id: string, first: string) => ({
    id,
    serverId: Number(id),
    first,
    last: '',
    birth: NOW,
    color: '#fff',
    slug: first.toLowerCase(),
  });
  const feeding = (id: string, childId: string): Entry => ({
    id,
    serverId: 1,
    childId,
    type: 'feeding',
    start: NOW - 20 * M,
    end: NOW,
    feedType: 'breast',
    method: 'left',
    amount: null,
    tags: [],
  });
  const timer = (id: string, childId: string): Timer => ({ id, childId, activity: 'sleep', name: 'Sleep', start: NOW, saveAs: 'sleep' });

  it('local-only child: deletes in memory only, no server call', async () => {
    // the seeded child 'c1' has no serverId => local-only
    s().openEditChild('c1');
    s().deleteChild('c1');
    expect(s().children).toHaveLength(0);
    expect(s().selectedChildId).toBe('');
    expect(s().childSheet).toBe(false);
    expect(s().editingChildId).toBeNull();
    expect(s().toast).toBe('Mira deleted');
    await flush();
    expect(h.childDeleted).toHaveLength(0);
  });

  /** Point the shared `loadFromServer` mock at a server view that still holds
   *  `survivors`. The default mock reports an EMPTY server, which `reconcileChildren`
   *  reads as "every child was deleted server-side" and drops. */
  const serverViewOf = (...survivors: ReturnType<typeof serverChild>[]) =>
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      children: survivors.map((c) => ({ ...c, id: String(c.serverId) })),
      entries: [],
      timers: [],
      selectedChildId: String(survivors[0]?.serverId ?? ''),
      lastFeed: {},
      measurements: [],
    } as any);

  it('server-backed selected child while online: server delete + purge + re-point', async () => {
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      entries: [feeding('feeding-1', '5')],
      measurements: [{ id: 'weight-1', serverId: 2, childId: '5', kind: 'weight', value: 5, date: NOW }],
      timers: [timer('t1', '5')],
      insightsLoaded: true,
      insightsEntries: [{ id: 'x' } as any],
      insightsError: true,
    });
    serverViewOf(serverChild('6', 'Nova'));
    void s().deleteChild('5');
    expect(s().children.map((c) => c.id)).toEqual(['6']);
    expect(s().selectedChildId).toBe('6');
    expect(s().entries).toHaveLength(0);
    expect(s().measurements).toHaveLength(0);
    expect(s().timers).toHaveLength(0);
    expect(s().insightsLoaded).toBe(false);
    expect(s().insightsEntries).toEqual([]);
    expect(s().insightsError).toBe(false);
    expect(s().childSheet).toBe(false);
    expect(s().showChildSwitcher).toBe(false);
    await flush();
    // The whole child is handed to the server delete: it is keyed by slug, and
    // only the child carries that.
    expect(h.childDeleted).toEqual([expect.objectContaining({ serverId: 5, slug: 'mira' })]);
    expect(s().toast).toBe('Mira deleted');
  });

  it('deleting the last remaining child leaves selectedChildId empty', async () => {
    useAppStore.setState({ children: [serverChild('5', 'Mira')], selectedChildId: '5' });
    void s().deleteChild('5');
    expect(s().children).toHaveLength(0);
    expect(s().selectedChildId).toBe('');
    await flush();
    expect(h.childDeleted).toEqual([expect.objectContaining({ serverId: 5 })]);
  });

  it('deleting a non-selected child leaves selection + loaded data intact', async () => {
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      entries: [feeding('feeding-1', '5')],
      timers: [timer('t1', '5')],
    });
    void s().deleteChild('6');
    expect(s().children.map((c) => c.id)).toEqual(['5']);
    expect(s().selectedChildId).toBe('5');
    expect(s().entries).toHaveLength(1);
    expect(s().timers).toHaveLength(1);
    await flush();
    expect(h.childDeleted).toEqual([expect.objectContaining({ serverId: 6 })]);
  });

  it("deleting the selected child leaves a sibling's timer running", async () => {
    // A timer belongs to whoever started it: an unconditional wipe in the re-point
    // branch stops every child's timers.
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      timers: [timer('t1', '5'), timer('t2', '6')],
    });
    serverViewOf(serverChild('6', 'Nova'));

    void s().deleteChild('5');

    expect(s().timers.map((t) => t.id)).toEqual(['t2']);
    await flush();
  });

  it("deleting a NON-selected child stops that child's orphaned timers", async () => {
    // Purging only when the deleted child was the SELECTED one leaves a non-selected
    // child's timers running forever, with no owner and no surface to stop them from.
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      timers: [timer('t1', '5'), timer('t2', '6')],
    });

    void s().deleteChild('6');

    expect(s().timers.map((t) => t.id)).toEqual(['t1']);
    await flush();
  });

  it('keeps a still-unstamped timer, which belongs to no deleted child', () => {
    // `t.childId !== id` is true for `undefined`, deliberately: a timer hydrate could
    // not attribute is not evidence that it was the deleted child's.
    const legacy: Timer = { id: 't-legacy', activity: 'sleep', name: 'Sleep', start: NOW, saveAs: 'sleep' };
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      timers: [legacy, timer('t1', '5')],
    });

    void s().deleteChild('5');

    expect(s().timers).toEqual([legacy]);
  });

  it('local mode: deletes in memory only, no server call', async () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [serverChild('5', 'Mira')],
      selectedChildId: '5',
    });
    void s().deleteChild('5');
    expect(s().children).toHaveLength(0);
    await flush();
    expect(h.childDeleted).toHaveLength(0);
  });

  it('server-backed child while offline: in-memory only, never an undurable server delete', async () => {
    useAppStore.setState({
      offline: true,
      children: [serverChild('5', 'Mira')],
      selectedChildId: '5',
    });
    void s().deleteChild('5');
    expect(s().children).toHaveLength(0);
    await flush();
    expect(h.childDeleted).toHaveLength(0);
  });

  // refresh() only bails on the simulateOffline override, not the real offline flag, so
  // an ungated refetch fires a doomed fetch while offline. A local-only child deleted
  // offline reaches this line: without the gate its delete is resurrected immediately.
  it('deleting while offline never fires the post-delete refetch', async () => {
    vi.mocked(loadFromServer).mockClear();
    useAppStore.setState({
      offline: true,
      children: [
        { id: 'local1', first: 'Mira', last: '', birth: NOW, color: '#fff' }, // never pushed
        serverChild('6', 'Nova'),
      ],
      selectedChildId: 'local1',
    });

    void s().deleteChild('local1');
    await flush();

    expect(s().selectedChildId).toBe('6');
    expect(loadFromServer).not.toHaveBeenCalled();
  });

  // The reported symptom: the child vanished, a success toast appeared, and the child
  // came back on the next refresh, the 404'd DELETE swallowed by a fire-and-forget catch.
  it('a failed server delete restores the child instead of claiming success', async () => {
    h.childDeleteFails = true;
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      entries: [feeding('feeding-1', '5')],
      measurements: [{ id: 'weight-1', serverId: 2, childId: '5', kind: 'weight', value: 5, date: NOW }],
    });

    await s().deleteChild('5');

    expect(s().children.map((c) => c.id)).toEqual(['5', '6']);
    expect(s().selectedChildId).toBe('5');
    expect(s().entries.map((e) => e.id)).toEqual(['feeding-1']);
    expect(s().measurements).toHaveLength(1);
    expect(s().toast).not.toBe('Mira deleted');
    expect(s().toast).toBe('Could not delete Mira');
  });

  it("purges the deleted child's treatments, and only theirs", async () => {
    // Treatments persist through their own store, so a deleted child's regimens
    // survive on disk and `treatmentReminders` keeps scheduling doses for a child
    // the app no longer has.
    const treatment = (id: string, childId: string): Treatment => ({
      id,
      childId,
      name: `med-${id}`,
      dosage: 2.5,
      dosageUnit: 'mL',
      scheduleMode: 'everyHours',
      everyHours: 8,
      timesOfDay: [],
      fromDate: NOW,
      active: true,
    });
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      treatments: [treatment('t-mira', '5'), treatment('t-nova', '6')],
    });

    await s().deleteChild('5');

    expect(s().treatments.map((c) => c.id)).toEqual(['t-nova']);
  });

  it("a failed server delete restores the child's treatments too", async () => {
    // A treatment lives only on this device until it syncs, so putting the child
    // back without their regimens loses them for good.
    h.childDeleteFails = true;
    const treatment: Treatment = {
      id: 't-mira',
      childId: '5',
      name: 'Paracetamol',
      dosage: 2.5,
      dosageUnit: 'mL',
      scheduleMode: 'everyHours',
      everyHours: 8,
      timesOfDay: [],
      fromDate: NOW,
      active: true,
    };
    useAppStore.setState({
      children: [serverChild('5', 'Mira')],
      selectedChildId: '5',
      treatments: [treatment],
    });

    await s().deleteChild('5');

    expect(s().children.map((c) => c.id)).toEqual(['5']);
    expect(s().treatments.map((c) => c.id)).toEqual(['t-mira']);
  });

  it('a failed server delete keeps entries written during the round trip', async () => {
    // The restore merges rather than snapping state back wholesale, so a write that
    // landed while the DELETE was in flight is not lost.
    h.childDeleteFails = true;
    useAppStore.setState({
      children: [serverChild('5', 'Mira')],
      selectedChildId: '5',
      entries: [feeding('feeding-1', '5')],
    });

    const pending = s().deleteChild('5');
    useAppStore.setState({ entries: [...s().entries, feeding('feeding-mid', '6')] });
    await pending;

    expect(s().entries.map((e) => e.id).sort()).toEqual(['feeding-1', 'feeding-mid']);
  });

  // Every history surface is scoped to the selected child and refetched inside
  // selectChild. deleteChild re-points the selection WITHOUT going through selectChild,
  // so the surviving child's History and Growth would sit empty until something else
  // refreshed.
  it('re-pointing after a delete loads the surviving child, and only after the DELETE lands', async () => {
    vi.mocked(loadFromServer).mockClear();
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
    });
    serverViewOf(serverChild('6', 'Nova'));

    void s().deleteChild('5');
    // Nothing may be fetched while the DELETE is in flight, or reconcileChildren
    // would re-add the child being deleted.
    expect(loadFromServer).not.toHaveBeenCalled();

    await flush();
    expect(loadFromServer).toHaveBeenCalledTimes(1);
    // Fetched for the SURVIVING child's server id, not the deleted one's.
    expect(vi.mocked(loadFromServer).mock.calls[0][1]).toBe(6);
    expect(s().children.map((c) => c.id)).toEqual(['6']);
  });

  it('deleting a non-selected child does not refetch: the selection did not move', async () => {
    vi.mocked(loadFromServer).mockClear();
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
    });

    void s().deleteChild('6');
    await flush();

    expect(loadFromServer).not.toHaveBeenCalled();
  });

  // reconcileChildren re-adds a child it cannot match locally under the SERVER-derived
  // id (String(serverId)), not the local one. A refresh completing while the DELETE is
  // in flight puts the child back as '5', and a rollback guard looking only for the
  // local id 'c1' splices a SECOND copy in beside it: same serverId, two ids.
  it('a failed server delete does not duplicate a child a mid-flight refresh already restored', async () => {
    h.childDeleteFails = true;
    useAppStore.setState({
      children: [{ ...serverChild('5', 'Mira'), id: 'c1' }, serverChild('6', 'Nova')],
      selectedChildId: 'c1',
    });

    const pending = s().deleteChild('c1');
    // A refresh lands mid-flight and reconciles the still-present server child
    // back in under its server-derived id.
    useAppStore.setState({ children: [serverChild('5', 'Mira'), ...s().children] });
    await pending;

    expect(s().children.filter((c) => c.serverId === 5)).toHaveLength(1);
    expect(s().children.map((c) => c.serverId).sort()).toEqual([5, 6]);
  });

  // deleteChild wipes the running timers when the deleted child was selected, and the
  // persistence subscription writes that empty array straight to the device. A
  // server-backed timer comes back on the next refresh; one started offline does not.
  it('a failed server delete restores the running timers it cleared', async () => {
    h.childDeleteFails = true;
    const localTimer = timer('t-local', '5');
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
      timers: [localTimer],
    });

    await s().deleteChild('5');

    expect(s().timers).toEqual([localTimer]);
  });

  it('a failed server delete does not refetch, so the restore is not clobbered', async () => {
    h.childDeleteFails = true;
    vi.mocked(loadFromServer).mockClear();
    useAppStore.setState({
      children: [serverChild('5', 'Mira'), serverChild('6', 'Nova')],
      selectedChildId: '5',
    });

    await s().deleteChild('5');
    await flush();

    expect(loadFromServer).not.toHaveBeenCalled();
    expect(s().children.map((c) => c.id)).toEqual(['5', '6']);
  });
});

describe('adopt sheet open/close (mirrors openAddChild/closeChildSheet)', () => {
  it('openAdopt opens the sheet', () => {
    expect(s().adoptSheet).toBe(false);
    s().openAdopt();
    expect(s().adoptSheet).toBe(true);
  });

  it('closeAdopt closes the sheet', () => {
    s().openAdopt();
    expect(s().adoptSheet).toBe(true);
    s().closeAdopt();
    expect(s().adoptSheet).toBe(false);
  });
});

describe('local mode: durable entityStore (empty start, no fake seed)', () => {
  it('enterLocal sets connection to local mode, connects, and persists it — without seeding fake children', async () => {
    useAppStore.setState({ connection: null, connected: false, children: [], entries: [] });
    vi.mocked(loadEntities).mockResolvedValueOnce(null);
    await s().enterLocal();
    expect(s().connection).toEqual({ mode: 'local' });
    expect(s().connected).toBe(true);
    expect(s().children).toEqual([]);
    expect(s().entries).toEqual([]);
    expect(saveConnection).toHaveBeenCalledWith({ mode: 'local' });
  });

  it('enterLocal loads persisted entities when a prior local session left some', async () => {
    const savedChild = { id: 'p1', first: 'Persisted', last: '', birth: NOW, color: '#000' };
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [savedChild],
      entries: [],
      measurements: [],
      selectedChildId: 'p1',
      lastFeed: { p1: { feedType: 'formula', method: 'bottle' } },
      legacyLastFeed: null,
    });
    await s().enterLocal();
    expect(s().children).toEqual([savedChild]);
    expect(s().selectedChildId).toBe('p1');
    expect(s().lastFeed).toEqual({ p1: { feedType: 'formula', method: 'bottle' } });
  });

  it('local hydrate loads persisted entities instead of seeding fake ones', async () => {
    const savedChild = { id: 'h1', first: 'Hydrated', last: '', birth: NOW, color: '#000' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [savedChild],
      entries: [],
      measurements: [],
      selectedChildId: 'h1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    await s().hydrate();
    expect(s().connected).toBe(true);
    expect(s().children).toEqual([savedChild]);
    expect(s().selectedChildId).toBe('h1');
  });

  it('local hydrate starts empty when nothing was ever persisted', async () => {
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    vi.mocked(loadEntities).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().children).toEqual([]);
    expect(s().entries).toEqual([]);
    expect(s().measurements).toEqual([]);
    expect(s().selectedChildId).toBe('');
  });

  it('the entity subscribe persists children on change (mirrors the timers subscribe)', () => {
    vi.mocked(saveChildren).mockClear();
    useAppStore.setState((st) => ({ children: [...st.children, { id: 'newc', first: 'New', last: '', birth: NOW, color: '#111' }] }));
    expect(saveChildren).toHaveBeenCalledWith(s().children);
  });

  it('disconnect clears the durable entity store', () => {
    s().disconnect();
    expect(clearEntities).toHaveBeenCalled();
  });

  // Without this, offline edit/delete ops queued against one server's serverIds survive
  // a disconnect and replay against whatever holds those ids on the NEXT server.
  it('disconnect clears pendingOps so a stale op cannot replay against a different server', () => {
    s().disconnect();
    expect(clearPendingOps).toHaveBeenCalled();
  });
});

describe('connectivity', () => {
  it('losing the network forces offline; regaining clears it', () => {
    s().setNetworkOnline(false);
    expect(s().offline).toBe(true);
    s().setNetworkOnline(true);
    expect(s().offline).toBe(false);
  });

  it('simulate-offline overrides even when the network is up', () => {
    s().setNetworkOnline(true);
    s().toggleOffline();
    expect(s().offline).toBe(true);
    expect(s().simulateOffline).toBe(true);
    s().toggleOffline();
    expect(s().offline).toBe(false);
  });
});

describe('refresh / reconnect', () => {
  it('clears a stuck offline flag when the server is reachable again', async () => {
    useAppStore.setState({ offline: true, networkOnline: true });
    await s().refresh();
    expect(s().offline).toBe(false);
    expect(s().networkOnline).toBe(true);
  });

  it('marks offline when the server is unreachable', async () => {
    useAppStore.setState({ offline: false });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));
    await s().refresh();
    expect(s().offline).toBe(true);
  });

  it('preserves local running timers across a refresh (server has none)', async () => {
    const timer: Timer = { id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 5 * M, saveAs: 'sleep' };
    useAppStore.setState({ timers: [timer], offline: true });
    await s().refresh();
    expect(s().timers).toEqual([timer]);
  });

  it('keeps an existing child avatar tint across a refresh, end to end', async () => {
    // A deliberately non-first tint, so a re-derived one comes back as
    // CHILD_COLORS[0] and fails rather than coincides.
    useAppStore.setState({
      children: [{ id: 'localA', serverId: 501, first: 'Mira', last: 'O', birth: NOW, color: CHILD_COLORS[3] }],
      selectedChildId: 'localA',
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    expect(s().children).toHaveLength(1);
    expect(s().children[0].id).toBe('localA');
    expect(s().children[0].color).toBe(CHILD_COLORS[3]);
  });

  it('keeps the selected child when it still exists after refresh', async () => {
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [
        { id: 'c0', first: 'A', last: '', birth: NOW },
        { id: 'c1', first: 'Mira', last: 'O', birth: NOW },
      ],
      entries: [],
      timers: [],
      selectedChildId: 'c0',
      lastFeed: {},
      measurements: [],
    });
    useAppStore.setState({ selectedChildId: 'c1' });
    await s().refresh();
    expect(s().selectedChildId).toBe('c1');
  });

  it('flushes queued writes after reconnecting', async () => {
    h.q = [{ id: 'x', childId: 'c1', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] }];
    useAppStore.setState({ offline: true, queueCount: 1 });
    // refresh() replaces `children` wholesale with the server's list, so the synced
    // child the queued flush needs has to come back from loadFromServer.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [SYNCED_C1],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    await flush();
    expect(h.pushed).toHaveLength(1);
    expect(s().queueCount).toBe(0);
  });

  it('does not clear a manual simulate-offline override', async () => {
    vi.mocked(loadFromServer).mockClear();
    useAppStore.setState({ simulateOffline: true, offline: true });
    await s().refresh();
    expect(s().offline).toBe(true);
    expect(loadFromServer).not.toHaveBeenCalled();
  });

  it('is a no-op in demo mode', async () => {
    vi.mocked(loadFromServer).mockClear();
    useAppStore.setState({ connection: { mode: 'local' }, offline: false });
    await s().refresh();
    expect(loadFromServer).not.toHaveBeenCalled();
    expect(s().offline).toBe(false);
  });

  it('clears the connection when the token has expired (401/403)', async () => {
    vi.mocked(loadFromServer).mockRejectedValueOnce(new ApiError(401, 'Invalid token'));
    await s().refresh();
    expect(s().connection).toBeNull();
    expect(s().connected).toBe(false);
    expect(s().connectError).toBeTruthy();
  });

  it('resets profile state on session expiry (401/403) so a later loadProfile refetches', async () => {
    useAppStore.setState({
      profile: { username: 'alex' },
      profileLoaded: true,
      profileLoading: false,
      profileError: false,
    });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new ApiError(401, 'Invalid token'));
    await s().refresh();
    expect(s().profile).toBeNull();
    expect(s().profileLoaded).toBe(false);
    expect(s().profileError).toBe(false);
    expect(s().profileLoading).toBe(false);

    // A later loadProfile can refetch since profileLoaded no longer blocks it.
    useAppStore.setState({ connection: { mode: 'server', serverUrl: 'http://x', token: 't2' } });
    await s().loadProfile();
    expect(loadProfileFromServer).toHaveBeenCalled();
    expect(s().profileLoaded).toBe(true);
  });

  it('keeps selectedChildId pointing at an offline-created child still visible after refresh (regression)', async () => {
    // Checking the server's child list only silently deselects an offline-created
    // child (kept visible via mergeUnsynced) back to the server's first.
    const localChild: Child = { id: 'localZ', first: 'Off', last: 'line', birth: NOW, color: '#abc' };
    useAppStore.setState({ children: [...s().children, localChild], selectedChildId: 'localZ' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    expect(s().selectedChildId).toBe('localZ');
    expect(s().children.map((c) => c.id)).toContain('localZ');
  });

  it('keeps an in-memory serverId==null child (created offline) across a refresh whose server data omits it', async () => {
    const localChild: Child = { id: 'localX', first: 'Off', last: 'line', birth: NOW, color: '#abc' };
    useAppStore.setState({ children: [...s().children, localChild] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    expect(s().children.map((c) => c.id)).toEqual(['localX', 'c1']);
  });

  it('keeps an in-memory serverId==null measurement (created offline) across a refresh whose server data omits it', async () => {
    const localMeasurement: Measurement = { id: 'localM', childId: 'c1', kind: 'weight', value: 4.2, date: NOW };
    useAppStore.setState({ measurements: [localMeasurement] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    expect(s().measurements.map((m) => m.id)).toEqual(['localM']);
  });

  it('an entry created before its child was pushed still resolves to that child after a refresh', async () => {
    // The whole orphaning class the id-rewrite bug caused: a child pushed after an
    // entry was logged against it must still own that entry once the server echoes
    // both back under server ids.
    useAppStore.setState({ children: [], entries: [], selectedChildId: '' });

    s().saveChild({ first: 'Ada', last: '', birth: NOW - 30 * 86400000 });
    const localId = s().children[0].id;

    // Let the push settle so serverId is stamped.
    await flush();

    const pushedChild = s().children.find((c) => c.id === localId);
    expect(pushedChild?.id).toBe(localId); // id must NOT have been rewritten
    expect(pushedChild?.serverId).toBe(777);

    // An entry logged against the local id, the way commitWrite always writes it.
    useAppStore.setState((st) => ({
      entries: [...st.entries, { id: 'e1', childId: localId, type: 'note', time: NOW, text: 'hi', tags: [] } as Entry],
    }));

    // A real server load never knows the local id: it writes the SERVER child id
    // verbatim, same as `selectedChildId` below.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '777', serverId: 777, first: 'Ada', last: '', birth: NOW - 30 * 86400000 }],
      entries: [{ id: 'e1', childId: '777', type: 'note', time: NOW, text: 'hi', tags: [] } as Entry],
      timers: [],
      selectedChildId: '777',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();

    const entry = s().entries.find((e) => e.id === 'e1');
    const owner = s().children.find((c) => c.id === entry?.childId);
    expect(owner).toBeDefined();
    expect(owner?.id).toBe(localId);
    expect(entry?.childId).toBe(localId);
  });

  // The `remapChildIds` unit test below exercises the helper in isolation and would not
  // catch a copy-paste slip in refresh's (or hydrate's / adopt's) own measurements
  // block, e.g. wiring `data.measurements` into `set()` instead of the remapped list.
  it('a measurement created before its child was pushed still resolves to that child after a refresh', async () => {
    useAppStore.setState({ children: [], measurements: [], selectedChildId: '' });

    s().saveChild({ first: 'Ada', last: '', birth: NOW - 30 * 86400000 });
    const localId = s().children[0].id;

    await flush();

    const pushedChild = s().children.find((c) => c.id === localId);
    expect(pushedChild?.id).toBe(localId);
    expect(pushedChild?.serverId).toBe(777);

    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '777', serverId: 777, first: 'Ada', last: '', birth: NOW - 30 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '777',
      lastFeed: {},
      measurements: [{ id: 'm1', childId: '777', kind: 'weight', value: 6.1, date: NOW }],
    });
    await s().refresh();

    const measurement = s().measurements.find((m) => m.id === 'm1');
    const owner = s().children.find((c) => c.id === measurement?.childId);
    expect(owner).toBeDefined();
    expect(owner?.id).toBe(localId);
    expect(measurement?.childId).toBe(localId);
  });

  it('remapChildIds rewrites a server-sourced childId to the matching local child id, leaving unresolved ones as-is', () => {
    const children: Child[] = [
      { id: 'local-abc', serverId: 777, first: 'Ada', last: '', birth: NOW, color: '#fff' },
    ];
    const entries = [
      { id: 'e1', childId: '777', type: 'note', time: NOW, text: 'hi', tags: [] } as Entry,
      // No child in `children` has serverId 999: it must be left untouched, not dropped.
      { id: 'e2', childId: '999', type: 'note', time: NOW, text: 'orphan-ish', tags: [] } as Entry,
    ];
    const measurements: Measurement[] = [{ id: 'm1', childId: '777', kind: 'weight', value: 4.2, date: NOW }];

    expect(remapChildIds(entries, children).map((e) => e.childId)).toEqual(['local-abc', '999']);
    expect(remapChildIds(measurements, children).map((m) => m.childId)).toEqual(['local-abc']);
  });

  it('selectedChildId still points at a real child after a push and a refresh', async () => {
    useAppStore.setState({ children: [], selectedChildId: '' });

    s().saveChild({ first: 'Ada', last: '', birth: NOW - 30 * 86400000 });
    const localId = s().children[0].id;
    expect(s().selectedChildId).toBe(localId);

    await flush();

    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '777', serverId: 777, first: 'Ada', last: '', birth: NOW - 30 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '777',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();

    const sel = s().selectedChildId;
    expect(s().children.some((c) => c.id === sel)).toBe(true);
    expect(sel).toBe(localId);
  });
});

// Every per-type list call in `loadFromServer` degrades to [] when it fails, so
// one timed-out /api/notes/ arrives as a positive "this child has no notes"
// answer: `entries` is replaced wholesale and `saveEntries` multiRemoves the
// month chunks it just emptied. The load names the slices it emptied per child
// (`LoadResult.incompleteSlices`) and this pipeline keeps the rows it holds.
describe('a partial server load never deletes history', () => {
  const marchNote: Entry = { id: 'note-march', serverId: 9, childId: 'c1', type: 'note', time: NOW - 40 * 86400000, text: 'bath, all fine', tags: [] };
  const serverMira = { id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 };
  /** The three slices one failed /api/notes/ empties in a single request. */
  const NOTES_SLICES = ['note', 'bath', 'milestone'] as const;

  /** A device that has already loaded this child's history once. */
  const seedLoaded = () =>
    useAppStore.setState({ children: [SYNCED_C1], selectedChildId: 'c1', entries: [marchNote] });

  it('keeps the previously loaded entries when a per-type fetch degraded, and never writes the shrunken list', async () => {
    seedLoaded();
    vi.mocked(saveEntries).mockClear();
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      // What the notes timeout produces: the whole type missing, with
      // `incompleteSlices` as the only thing saying the answer is a floor.
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': [...NOTES_SLICES] },
    });

    await s().refresh();

    expect(s().entries.map((e) => e.id)).toEqual(['note-march']);
    // And durably so: `saveEntries` removes a month chunk precisely when the list
    // it is handed no longer has that month's entries.
    for (const [written] of vi.mocked(saveEntries).mock.calls) expect(written).toContainEqual(marchNote);
  });

  it('still clears when the server genuinely answers empty, so a real delete propagates', async () => {
    // The counterpart the guard must not swallow: the note was deleted in Baby
    // Buddy's own UI, every request answered, and an empty list is the ANSWER.
    seedLoaded();
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: {},
    });

    await s().refresh();

    expect(s().entries).toEqual([]);
  });

  it('clears the slices that DID answer, even while another slice is frozen', async () => {
    // Per slice, not per child: the notes request failed so its rows are kept, but the
    // feeding that answered and came back absent was really deleted and must go.
    const feed: Entry = { id: 'feed-old', serverId: 12, childId: 'c1', type: 'feeding', start: NOW - 40 * 86400000, end: NOW - 40 * 86400000 + 20 * M, feedType: 'breast', method: 'left', amount: null, tags: [] };
    seedLoaded();
    useAppStore.setState({ entries: [marchNote, feed] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': [...NOTES_SLICES] },
    });

    await s().refresh();

    expect(s().entries.map((e) => e.id)).toEqual(['note-march']);
  });

  it('takes a degraded slice AS-IS when the device holds no rows for it', async () => {
    // Nothing on disk for that slice means nothing an empty answer can delete, so the
    // answer is taken. Through this pipeline it is the per-slice granularity doing the
    // work; the holds-nothing arm itself is pinned as a unit test below.
    const feed: Entry = { id: 'feed-new', serverId: 13, childId: '501', type: 'feeding', start: NOW - 60 * M, end: NOW - 40 * M, feedType: 'breast', method: 'left', amount: null, tags: [] };
    useAppStore.setState({ children: [SYNCED_C1], selectedChildId: 'c1', entries: [] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [feed],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': [...NOTES_SLICES] },
    });

    await s().refresh();

    expect(s().entries.map((e) => e.id)).toEqual(['feed-new']);
  });

  it('a permanently failing endpoint does not freeze the slices that keep answering', async () => {
    // /api/medication/ 500s on this instance every single time. Its rows are kept
    // across refresh after refresh, but everything else stays live: a per-child guard
    // would freeze this child's whole history while that one endpoint stays broken.
    const dose: Entry = { id: 'med-1', serverId: 21, childId: 'c1', type: 'medication', time: NOW - 40 * 86400000, name: 'Paracetamol', dosage: 2.5, dosageUnit: 'mL', tags: [] };
    useAppStore.setState({ children: [SYNCED_C1], selectedChildId: 'c1', entries: [dose, marchNote] });
    const degradedMedication = {
      treatments: [],
      children: [serverMira],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': ['medication'] as LoadSlice[] },
    };
    vi.mocked(loadFromServer)
      .mockResolvedValueOnce({ ...degradedMedication, entries: [{ ...marchNote, childId: '501' }] })
      .mockResolvedValueOnce({
        ...degradedMedication,
        // Written on another device between the two refreshes.
        entries: [{ id: 'note-elsewhere', serverId: 30, childId: '501', type: 'note', time: NOW - M, text: 'from the tablet', tags: [] }],
      });

    await s().refresh();
    await s().refresh();

    // The new note arrived and the one deleted elsewhere went: not frozen.
    expect(s().entries.map((e) => e.id).sort()).toEqual(['med-1', 'note-elsewhere']);
  });

  it('treats a load that says nothing at all as complete (absent means all complete)', async () => {
    // The field is optional: absent is what a caller that cannot degrade sends,
    // so it must keep meaning "this answer is whole", not "guard everything".
    seedLoaded();
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    expect(s().entries).toEqual([]);
  });

  it('keeps an entry in a degraded slice logged WHILE that fetch was in flight', async () => {
    // The rows carried over come from the state read before the fetch, so the queue
    // (read after it) is the only home of an entry logged in between. A note, so it
    // lands in the same slice the failure emptied rather than an untouched one.
    const midFlight: Entry = { id: 'mid-1', childId: 'c1', type: 'note', time: NOW, text: 'logged mid-request', tags: [] };
    seedLoaded();
    h.q = [midFlight];
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': [...NOTES_SLICES] },
    });

    await s().refresh();

    expect(s().entries.map((e) => e.id).sort()).toEqual(['mid-1', 'note-march']);
  });

  it('carries the child\'s measurements and treatments over too', async () => {
    // The measurement fan-out and the treatment request sit behind the same catch.
    // Measurements name the failing KIND, so the height that answered still clears
    // while the weight is kept.
    const weight: Measurement = { id: 'm-1', serverId: 4, childId: 'c1', kind: 'weight', value: 5.2, date: NOW - 40 * 86400000 };
    const height: Measurement = { id: 'm-2', serverId: 5, childId: 'c1', kind: 'height', value: 58, date: NOW - 40 * 86400000 };
    const vitamin: Treatment = { id: 'tr-1', serverId: 6, childId: 'c1', name: 'Vitamin D', scheduleMode: 'timesOfDay', timesOfDay: ['morning'], fromDate: NOW - 40 * 86400000, active: true };
    seedLoaded();
    useAppStore.setState({ measurements: [weight, height], treatments: [vitamin] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '501': ['weight', 'treatment', ...NOTES_SLICES] },
    });

    await s().refresh();

    expect(s().measurements).toEqual([weight]);
    expect(s().treatments).toEqual([vitamin]);
  });

  // The two arms of `carryOverIncomplete`'s contract that today's producer cannot
  // reach: it empties a slice completely whenever that slice degrades, so no answer it
  // builds ever carries a row in a degraded slice. A load that fails one PAGE would.
  describe('carryOverIncomplete (the guard itself)', () => {
    const row = (id: string, childId: string, type: string) => ({ id, childId, type });
    const degraded = (childId: string, ...slices: string[]) =>
      new Map([[childId, new Set(slices)]]) as ReadonlyMap<string, ReadonlySet<LoadSlice>>;

    it('keeps the rows held for a degraded slice INSTEAD of the ones the answer still offered', () => {
      // Not a union: a row the device does not have was either created elsewhere (it
      // lands on the next whole answer, one refresh late) or is the partial half of a
      // broken read. Unioning would also mean a row deleted server-side never leaves.
      const held = [row('n-1', 'c1', 'note'), row('n-2', 'c1', 'note')];
      const answer = [row('n-3', 'c1', 'note'), row('f-1', 'c1', 'feeding')];

      const out = carryOverIncomplete(answer, held, degraded('c1', 'note'), (r) => r.type as LoadSlice);

      expect(out.map((r) => r.id)).toEqual(['f-1', 'n-1', 'n-2']);
    });

    it('takes the answer as-is for a degraded slice it holds nothing for', () => {
      // Nothing on disk to lose, so the rows the server did return are strictly better
      // than none. Only reachable with an answer that carries rows in a degraded slice,
      // which is why it is pinned here and not through the store.
      const answer = [row('n-3', 'c1', 'note')];

      const out = carryOverIncomplete(answer, [], degraded('c1', 'note'), (r) => r.type as LoadSlice);

      expect(out).toBe(answer); // and the same reference: no needless write
    });

    it('leaves a child with no degraded slice alone, rows and reference alike', () => {
      const answer = [row('n-3', 'c1', 'note')];

      const out = carryOverIncomplete(answer, [row('n-1', 'c1', 'note')], degraded('c2', 'note'), (r) => r.type as LoadSlice);

      expect(out).toBe(answer);
    });
  });

  it('a FIRST connect to a server with one broken endpoint still opens on the rows it did return', async () => {
    // A device with nothing stored yet, and a server whose /api/medication/ 500s on
    // every load. Guarding the whole CHILD on that one broken endpoint, as a per-child
    // signal must, shows a blank history and keeps showing it on every later refresh.
    useAppStore.setState({ connection: null, connected: false, children: [], entries: [], measurements: [], selectedChildId: '' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [serverMira],
      entries: [{ id: 'feed-1', serverId: 14, childId: '501', type: 'feeding', start: NOW - 60 * M, end: NOW - 40 * M, feedType: 'breast', method: 'left', amount: null, tags: [] }],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [{ id: 'm-9', serverId: 8, childId: '501', kind: 'weight', value: 5.4, date: NOW - 86400000 }],
      incompleteSlices: { '501': ['medication'] },
    });

    await s().connect('http://x', 't');

    expect(s().entries.map((e) => e.id)).toEqual(['feed-1']);
    expect(s().measurements.map((m) => m.id)).toEqual(['m-9']);
  });
});

// Taking the server load wholesale (`...data`) re-keys every child to its
// server-derived id. After a session expiry, where the entity store still holds
// the old children under local ids plus serverIds, that destroys the local-id
// mapping: a queued entry referencing an adopt-origin LOCAL child id can never
// resolve and sits in the queue failing forever. connect() routes through the
// same `applyServerLoad` pipeline as refresh() instead.
describe('connect() reconciles the server load with local data (session-expiry reconnect)', () => {
  it('a post-expiry reconnect keeps local child ids from the entity store, so a queued entry still resolves and flushes', async () => {
    // Post-401 cold-start shape: no connection, memory empty, the entity store still
    // holding the adopt-origin child under its LOCAL id, and a queued entry referencing
    // that id. The stored data came from THIS server, which is what licenses the merge.
    h.entityOrigin = 'http://x';
    const queued: Entry = { id: 'qx', childId: 'child1712-abc', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    h.q = [queued];
    useAppStore.setState({
      connection: null,
      connected: false,
      children: [],
      entries: [],
      measurements: [],
      selectedChildId: '',
      queueCount: 1,
      queuedIds: ['qx'],
    });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'child1712-abc', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
      entries: [],
      measurements: [{ id: 'mLocal', childId: 'child1712-abc', kind: 'weight', value: 5.1, date: NOW }],
      selectedChildId: 'child1712-abc',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    await s().connect('http://x', 't2');
    await flush(); // let the post-connect flush trio settle

    expect(s().connected).toBe(true);
    expect(s().connecting).toBe(false);
    // The child kept its LOCAL id (reconciled by serverId, not replaced).
    expect(s().children.map((c) => c.id)).toEqual(['child1712-abc']);
    expect(s().selectedChildId).toBe('child1712-abc');
    expectSelectionNamesARealChild();
    // The queued entry stayed visible AND flushed: its local childId resolved to
    // serverId 501 through the kept child.
    expect(s().entries.map((e) => e.id)).toContain('qx');
    expect(h.pushed).toHaveLength(1);
    expect(h.q).toHaveLength(0);
    // The unsynced measurement survived the reconnect too.
    expect(s().measurements.map((m) => m.id)).toContain('mLocal');
  });

  it('a post-expiry reconnect carries the pre-map feeding fallback out of the entity store', async () => {
    // hydrate's no-connection branch reads no entity store, so on a cold start parked
    // at the reconnect screen this is the only place the legacy value can reach state.
    // Without it the sheet opens on the built-in default, not the pre-map value.
    h.entityOrigin = 'http://x';
    useAppStore.setState({
      connection: null,
      connected: false,
      children: [],
      entries: [],
      measurements: [],
      selectedChildId: '',
      lastFeed: {},
      legacyLastFeed: LAST_FEED_DEFAULT,
    });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
      entries: [],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: { feedType: 'formula', method: 'bottle' },
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    await s().connect('http://x', 't2');
    await flush();

    expect(s().legacyLastFeed).toEqual({ feedType: 'formula', method: 'bottle' });
    s().openSheet('feeding');
    expect(s().te.feedType).toBe('formula');
  });

  it('a running local-only timer (serverId == null) survives connect even when the server answers an empty timers list', async () => {
    h.entityOrigin = 'http://x'; // same-server reconnect: the merge is licensed
    const running: Timer = { id: 't-local', activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW - 5 * M, childId: 'c1' };
    // Warm post-expiry state: connection cleared, memory (and the on-device
    // timer copy, via the persistence subscribe) still holds the timer.
    useAppStore.setState({ connection: null, connected: false, timers: [running] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 }],
      entries: [],
      // A real empty answer, NOT null: the null-guard never fires here, and a
      // wholesale spread drops the running timer on exactly this shape.
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });

    await s().connect('http://x', 't2');
    await flush();

    // Assert on id only: the post-connect flushUnsynced may already have stamped a
    // serverId on the kept timer (its child is synced).
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0]).toMatchObject({ id: 't-local' });
  });

  it('a fresh connect with no local data takes the server load as-is (children under server-derived ids, server selection)', async () => {
    useAppStore.setState({
      connection: null,
      connected: false,
      children: [],
      entries: [],
      measurements: [],
      selectedChildId: '',
      timers: [],
    });
    // The entity store is empty too (the loadEntities mock default is null).
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '7', serverId: 7, first: 'Nova', last: 'O', birth: NOW - 10 * 86400000 }],
      entries: [{ id: 'se1', serverId: 21, childId: '7', type: 'note', time: NOW, text: 'hi', tags: [] } as Entry],
      timers: [{ id: 'tsrv3', serverId: 3, childId: '7', activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW - M }],
      selectedChildId: '7',
      lastFeed: { '7': { feedType: 'formula', method: 'bottle' } },
      measurements: [{ id: 'sm1', serverId: 11, childId: '7', kind: 'weight', value: 4.4, date: NOW }],
    });

    await s().connect('http://x', 't');
    await flush();

    expect(s().children.map((c) => c.id)).toEqual(['7']);
    expect(s().selectedChildId).toBe('7');
    expect(s().entries.map((e) => e.id)).toEqual(['se1']);
    expect(s().measurements.map((m) => m.id)).toEqual(['sm1']);
    expect(s().timers.map((t) => t.id)).toEqual(['tsrv3']);
    expect(s().lastFeed).toEqual({ '7': { feedType: 'formula', method: 'bottle' } });
    expectSelectionNamesARealChild();
    // connect stamps the origin, so the entity store's new contents are labeled with
    // the server they came from.
    expect(h.entityOrigin).toBe('http://x');
  });

  it('connecting to a DIFFERENT server than the stored data came from takes the server load wholesale (no cross-server merge)', async () => {
    // Same post-expiry shape as the merge test above, but the stored data belongs to
    // another server. Numeric server ids collide across servers (child 501 exists on
    // both), so a merge here grafts one family's local records onto another's children.
    h.entityOrigin = 'https://old.lan';
    const queued: Entry = { id: 'qx', childId: 'child1712-abc', type: 'diaper', time: NOW, wet: true, solid: false, color: null, tags: [] };
    h.q = [queued];
    useAppStore.setState({
      connection: null,
      connected: false,
      children: [],
      entries: [],
      measurements: [],
      selectedChildId: '',
      queueCount: 1,
      queuedIds: ['qx'],
    });
    // Not `mockResolvedValueOnce`: the gate must not even need this read, and
    // a leftover one-shot value would leak into a later test's loadEntities.
    vi.mocked(loadEntities).mockResolvedValue({
      children: [{ id: 'child1712-abc', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
      entries: [],
      measurements: [],
      selectedChildId: 'child1712-abc',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Zoe', last: 'Q', birth: NOW - 30 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    await s().connect('http://x', 't2');
    await flush();

    // Server-derived ids only: the old server's local id must not survive.
    expect(s().children.map((c) => c.id)).toEqual(['501']);
    expect(s().selectedChildId).toBe('501');
    expectSelectionNamesARealChild();
    // The other family's queued entry must NOT flush into this server's children.
    expect(h.pushed).toHaveLength(0);
    expect(h.q).toHaveLength(1);
    // The data now stored belongs to the new server: origin re-stamped.
    expect(h.entityOrigin).toBe('http://x');
  });

  it('in-memory children from another origin are not merged either (the gate sits ahead of both local sides)', async () => {
    // Warm shape: a 401 cleared the connection but left server A's children in memory,
    // serverIds and all. Connecting to server B, whose child list reuses the same
    // numeric id, must not keep A's local id.
    h.entityOrigin = 'https://old.lan';
    useAppStore.setState({
      connection: null,
      connected: false,
      children: [{ id: 'cA', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' }],
      entries: [],
      measurements: [],
      selectedChildId: 'cA',
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Zoe', last: 'Q', birth: NOW - 30 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    await s().connect('http://x', 't2');
    await flush();

    expect(s().children.map((c) => c.id)).toEqual(['501']);
    expect(s().selectedChildId).toBe('501');
    expectSelectionNamesARealChild();
  });

  it('enterLocal stamps the entity origin as local, so a later server connect cannot merge local-mode data by serverId', async () => {
    await s().enterLocal();
    expect(h.entityOrigin).toBe('local');
  });
});

describe('selectedChildId fallback resolves in local id space (regression: a server-space id used as a local-space fallback)', () => {
  it('refresh: a sibling deleted server-side re-points selectedChildId at a REMAINING local child, not a bare server id', async () => {
    // The other parent deletes childBBB in Baby Buddy's web UI while Budkin still has
    // it selected. `loadFromServer` sets its own `selectedChildId` to `children[0]?.id`,
    // a SERVER id string: it must be resolved back into local id space via
    // `resolveSelectedChildId`, not compared against local ids directly.
    const childAAA: Child = { id: 'childAAA', serverId: 1, first: 'A', last: '', birth: NOW, color: '#fff' };
    const childBBB: Child = { id: 'childBBB', serverId: 2, first: 'B', last: '', birth: NOW, color: '#eee' };
    useAppStore.setState({ children: [childAAA, childBBB], selectedChildId: 'childBBB' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '1', serverId: 1, first: 'A', last: '', birth: NOW }], // childBBB gone
      entries: [],
      timers: [],
      selectedChildId: '1', // repository.ts: children[0]?.id, a SERVER id, not a local one
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    expect(s().children.map((c) => c.id)).toEqual(['childAAA']);
    expect(s().selectedChildId).toBe('childAAA'); // resolved into local id space, not left as '1'
    expectSelectionNamesARealChild();
  });

  it('hydrate: a sibling deleted server-side re-points the persisted selection at a REMAINING local child', async () => {
    const childAAA: Child = { id: 'childAAA', serverId: 1, first: 'A', last: '', birth: NOW, color: '#fff' };
    const childBBB: Child = { id: 'childBBB', serverId: 2, first: 'B', last: '', birth: NOW, color: '#eee' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [childAAA, childBBB],
      entries: [],
      measurements: [],
      selectedChildId: 'childBBB',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '1', serverId: 1, first: 'A', last: '', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
    });

    await s().hydrate();
    await flush(); // let the background refresh finish its merge

    expect(s().children.map((c) => c.id)).toEqual(['childAAA']);
    expect(s().selectedChildId).toBe('childAAA');
    expectSelectionNamesARealChild();
  });

  it('adopt: a stale selection not carried into the reconciled list falls back to a REAL local child, not a bare server id', async () => {
    const localChild: Child = { id: 'localM', first: 'M', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [localChild],
      // A selection naming no local child at all forces adopt's post-upload
      // reconciliation into its fallback branch.
      selectedChildId: 'stale-not-a-real-child',
    });
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => ({ ...c, serverId: 501 })),
      entries: state.entries,
      measurements: state.measurements,
    }));
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'M', last: '', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    expect(s().children.map((c) => c.id)).toEqual(['localM']); // local id preserved
    expect(s().selectedChildId).toBe('localM');
    expectSelectionNamesARealChild();
  });
});

describe('history is scoped to the selected child', () => {
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const theo: Child = { id: 'localTheo', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' };
  const expecting: Child = { id: 'localBean', first: 'Bean', last: '', birth: NOW + 60 * 86400000, color: '#ddd', expected: true };
  /** A record owned by Mira, the server's FIRST child, as it arrives from
   *  loadFromServer: `childId` is still in SERVER id space at that point. */
  const miraFeed: Entry = { id: 'f1', childId: '1', tags: [], type: 'feeding', start: NOW - 3600000, end: NOW - 3000000, feedType: 'breast', method: 'left', amount: null };
  const serverChildren = [
    { id: '1', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' },
    { id: '2', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' },
  ];

  it('refresh asks the server for the SELECTED child, not the server\'s first', async () => {
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localTheo' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: serverChildren,
      entries: [],
      timers: [],
      selectedChildId: '2',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    // The SERVER id of the locally selected child, bridged from local id space.
    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[1]).toBe(2);
    expect(s().selectedChildId).toBe('localTheo');
    expectSelectionNamesARealChild();
  });

  it('hydrate asks the server for the persisted local selection', async () => {
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [mira, theo],
      entries: [],
      measurements: [],
      selectedChildId: 'localTheo',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: serverChildren,
      entries: [],
      timers: [],
      selectedChildId: '2',
      lastFeed: {},
      measurements: [],
    });

    await s().hydrate();

    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[1]).toBe(2);
    expect(s().selectedChildId).toBe('localTheo');
  });

  it('hydrate passes no preferred child when the selection has never been pushed', async () => {
    // An expecting child has no serverId, so there is nothing the server could
    // match. loadFromServer must fall back to its own children[0], as before.
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [mira, expecting],
      entries: [],
      measurements: [],
      selectedChildId: 'localBean',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: serverChildren,
      entries: [],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
    });

    await s().hydrate();

    expect(vi.mocked(loadFromServer).mock.calls.at(-1)?.[1]).toBeNull();
  });

  it("refresh with an expecting child selected does not surface a sibling's entries", async () => {
    // An expecting child has no serverId, so loadFromServer falls back to the server's
    // first child (Mira) and her records DO land in the flat `entries` array. What must
    // not happen is those records showing under the expecting child, which is what
    // every history surface reads via `entriesForChild`.
    useAppStore.setState({ children: [mira, expecting], selectedChildId: 'localBean', entries: [] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: serverChildren,
      entries: [miraFeed],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    expect(s().selectedChildId).toBe('localBean');
    // The store still holds the sibling's record, remapped into local id space.
    expect(s().entries.find((e) => e.id === 'f1')?.childId).toBe('localMira');
    expect(entriesForChild(s().entries, s().selectedChildId)).toEqual([]);
    expect(entriesForChild(s().entries, 'localMira').map((e) => e.id)).toEqual(['f1']);
  });

  it("switching to a sibling never shows the other child's records", async () => {
    // The same rule with no expecting child involved.
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localTheo', entries: [] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: serverChildren,
      entries: [miraFeed],
      timers: [],
      selectedChildId: '2',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    expect(entriesForChild(s().entries, 'localTheo')).toEqual([]);
  });
});

describe('switching child is purely local (server mode)', () => {
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const theo: Child = { id: 'localTheo', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' };
  const expecting: Child = { id: 'localBean', first: 'Bean', last: '', birth: NOW + 60 * 86400000, color: '#ddd', expected: true };
  const theoFeed: Entry = { id: 'tf1', childId: 'localTheo', tags: [], type: 'feeding', start: NOW - 3600000, end: NOW - 3000000, feedType: 'breast', method: 'left', amount: null };

  it('draws the sibling from records already in memory, with no refetch', async () => {
    // Every child's records are resident, so the switch is a local UI action: 13
    // requests per tap of the switcher to redraw what is already on screen is waste.
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localMira', entries: [theoFeed] });
    vi.mocked(loadFromServer).mockClear();

    s().selectChild('localTheo');
    await flush();

    expect(vi.mocked(loadFromServer)).not.toHaveBeenCalled();
    // And Theo's history is on screen anyway, which is the whole point.
    expect(entriesForChild(s().entries, 'localTheo').map((e) => e.id)).toEqual(['tf1']);
  });

  it('does not hit the server in local mode either', async () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [mira, theo],
      selectedChildId: 'localMira',
    });
    vi.mocked(loadFromServer).mockClear();

    s().selectChild('localTheo');
    await flush();

    expect(vi.mocked(loadFromServer)).not.toHaveBeenCalled();
    expect(s().selectedChildId).toBe('localTheo');
  });

  it('selects an expecting child without reaching for the network', async () => {
    // An expecting child has no serverId and no server records at all. The display
    // filter is what keeps a sibling's records off their screen.
    useAppStore.setState({ children: [mira, expecting], selectedChildId: 'localMira', entries: [] });
    vi.mocked(loadFromServer).mockClear();

    s().selectChild('localBean');
    await flush();

    expect(vi.mocked(loadFromServer)).not.toHaveBeenCalled();
    expect(s().selectedChildId).toBe('localBean');
  });

  it('keeps resetting the insights cache (pre-existing behaviour)', async () => {
    useAppStore.setState({
      children: [mira, theo],
      selectedChildId: 'localMira',
      insightsLoaded: true,
      insightsEntries: [theoFeed],
      insightsError: true,
    });
    vi.mocked(loadFromServer).mockClear();

    s().selectChild('localTheo');
    await flush();

    expect(s().insightsLoaded).toBe(false);
    expect(s().insightsEntries).toEqual([]);
    expect(s().insightsError).toBe(false);
  });
});

describe('server mode holds every child, not just the selected one', () => {
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const theo: Child = { id: 'localTheo', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' };
  const serverChildren = [
    { id: '1', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' },
    { id: '2', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' },
  ];
  // Server-id keyed, the way a load hands them over; `remapChildIds` moves them
  // into local id space on the way in.
  const miraNap: Entry = { id: 'mn1', childId: '1', tags: [], type: 'sleep', start: NOW - 7200000, end: NOW - 5400000, nap: true };
  const theoFeed: Entry = { id: 'tf1', childId: '2', tags: [], type: 'feeding', start: NOW - 3600000, end: NOW - 3000000, feedType: 'breast', method: 'left', amount: null };

  it("keeps the sibling's records through a refresh instead of deleting them", async () => {
    // A single-child load answers for the selection alone, and `applyServerLoad`
    // replaces `entries` wholesale, so every refresh drops the sibling's rows from
    // state and the persistence subscription deletes the month chunks that emptied.
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localMira', entries: [] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      treatments: [],
      children: serverChildren,
      entries: [miraNap, theoFeed],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
      incompleteSlices: {},
    });

    await s().refresh();

    expect(entriesForChild(s().entries, 'localMira').map((e) => e.id)).toEqual(['mn1']);
    expect(entriesForChild(s().entries, 'localTheo').map((e) => e.id)).toEqual(['tf1']);
  });

  it('carries a feeding prefill for both children out of one load', async () => {
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localMira', lastFeed: {} });
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      treatments: [],
      children: serverChildren,
      entries: [],
      timers: [],
      selectedChildId: '1',
      lastFeed: { '1': { feedType: 'solid', method: 'self' }, '2': { feedType: 'breast', method: 'left' } },
      measurements: [],
      incompleteSlices: {},
    });

    await s().refresh();

    // Both keys, both translated out of the server's id space.
    expect(s().lastFeed).toEqual({
      localMira: { feedType: 'solid', method: 'self' },
      localTheo: { feedType: 'breast', method: 'left' },
    });
  });

  it("freezes only the child whose slice degraded, and applies the sibling's answer", async () => {
    // `incompleteSlices` is per (child, slice): one child's timed-out request must not
    // hold back the other's rows, nor let the empty answer for its own slice through.
    const miraOldNap: Entry = { id: 'mn0', childId: 'localMira', tags: [], type: 'sleep', start: NOW - 86400000, end: NOW - 82800000, nap: true };
    const theoOldFeed: Entry = { id: 'tf0', childId: 'localTheo', tags: [], type: 'feeding', start: NOW - 86400000, end: NOW - 82800000, feedType: 'breast', method: 'left', amount: null };
    useAppStore.setState({
      children: [mira, theo],
      selectedChildId: 'localMira',
      entries: [miraOldNap, theoOldFeed],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      treatments: [],
      children: serverChildren,
      // Mira's sleep request failed, so her slice comes back empty; Theo's
      // feeding answered and genuinely no longer holds the old row.
      entries: [],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
      incompleteSlices: { '1': ['sleep'] },
    });

    await s().refresh();

    // Mira's nap is kept (her answer was a floor, not an answer)...
    expect(entriesForChild(s().entries, 'localMira').map((e) => e.id)).toEqual(['mn0']);
    // ...and Theo's deleted feed really is gone (his answer was whole).
    expect(entriesForChild(s().entries, 'localTheo')).toEqual([]);
  });
});

describe("editing a sibling's row from the History household view", () => {
  // The household view puts a row on screen whose child is NOT the selected one, and
  // tapping it opens the ordinary editor. The edit path PATCHes `child:` along with
  // everything else, so seeding the sheet from the SELECTION rather than the record
  // would move the server row to the wrong child.
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const theo: Child = { id: 'localTheo', serverId: 2, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#eee' };
  const theoNap: Entry = { id: 'tn1', childId: 'localTheo', tags: [], type: 'sleep', start: NOW - 7200000, end: NOW - 5400000, nap: true };

  beforeEach(() => {
    useAppStore.setState({ children: [mira, theo], selectedChildId: 'localMira', entries: [theoNap] });
  });

  it("opens the sheet on the ROW's child, not the selected one", () => {
    s().openEdit('tn1');
    expect(s().sheetChildIds).toEqual(['localTheo']);
  });

  it('saves the edit back against that same child', async () => {
    s().openEdit('tn1');
    s().setNap(false);
    await s().save();

    const saved = s().entries.find((e) => e.id === 'tn1');
    expect(saved?.childId).toBe('localTheo');
    expect(saved).toMatchObject({ type: 'sleep', nap: false });
  });

  it('leaves the global selection where it was', async () => {
    s().openEdit('tn1');
    await s().save();

    expect(s().selectedChildId).toBe('localMira');
  });

  it('deletes a sibling row without touching the selected child', () => {
    s().deleteEntry('tn1');
    expect(s().entries.find((e) => e.id === 'tn1')).toBeUndefined();
    expect(s().selectedChildId).toBe('localMira');
  });
});

describe('a measurement saved DURING a refresh survives it', () => {
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const serverChildren = [{ id: '1', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' }];

  it('keeps it even though its push stamped a serverId before the apply', async () => {
    // The race: the fetch goes out, the user saves a weight, its push stamps a
    // serverId on the in-memory row, then the answer lands. The answer predates
    // the measurement, and the stamp means `serverId == null` no longer
    // recognises it as unsynced, so it used to be dropped.
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', measurements: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    const refreshing = s().refresh();
    // `refresh` reads on-device timers before it fetches, so let that await
    // settle: until it does there is no `resolveLoad` yet.
    await flush();
    // Saved while the request is in flight, then stamped as the real push does.
    useAppStore.setState({
      measurements: [{ id: 'm-mid', serverId: 77, childId: 'localMira', kind: 'weight', value: 5.2, date: NOW }],
    });

    resolveLoad({
      treatments: [],
      children: serverChildren,
      entries: [],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
      incompleteSlices: {},
    });
    await refreshing;
    await flush();

    expect(s().measurements.map((m) => m.id)).toEqual(['m-mid']);
  });

  it('still lets a measurement deleted server-side go', async () => {
    // The guard must not become "keep everything the answer omits": a row that
    // predates the fetch and is absent from the answer was deleted elsewhere,
    // and resurrecting it would make deletion impossible.
    useAppStore.setState({
      children: [mira],
      selectedChildId: 'localMira',
      measurements: [{ id: 'm-old', serverId: 42, childId: 'localMira', kind: 'weight', value: 4.1, date: NOW - 86400000 }],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      treatments: [],
      children: serverChildren,
      entries: [],
      timers: [],
      selectedChildId: '1',
      lastFeed: {},
      measurements: [],
      incompleteSlices: {},
    });

    await s().refresh();

    expect(s().measurements).toEqual([]);
  });
});

describe('refresh timer reconcile (widget writes timers out-of-band)', () => {
  const sleepTimer: Timer = { id: 't1', activity: 'sleep', name: 'Sleep', start: NOW, saveAs: 'sleep' };

  it('picks up a widget-started timer the in-memory list does not have', async () => {
    useAppStore.setState({ timers: [] });
    h.timers = [sleepTimer];                // widget wrote storage while app was warm
    await useAppStore.getState().refresh();
    expect(useAppStore.getState().timers).toEqual([sleepTimer]);
  });

  it('drops a timer the widget has stopped (absent from storage)', async () => {
    useAppStore.setState({ timers: [sleepTimer] });
    h.timers = [];                                   // widget stopped it, storage empty
    await useAppStore.getState().refresh();
    expect(useAppStore.getState().timers).toEqual([]);
  });

  it('reconciles timers from storage even when the server is unreachable', async () => {
    useAppStore.setState({ timers: [sleepTimer] }); // persist mock writes this to storage too
    h.timers = [];
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));
    await useAppStore.getState().refresh();
    expect(useAppStore.getState().offline).toBe(true);
    expect(useAppStore.getState().timers).toEqual([]);
  });
});

describe('timer lifecycle races during an in-flight refresh', () => {
  const mira: Child = { id: 'localMira', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' };
  const serverChildren = [{ id: '1', serverId: 1, first: 'Mira', last: '', birth: NOW - 200 * 86400000, color: '#fff' }];
  const emptyLoad = (timers: Timer[] = []) => ({
    treatments: [],
    children: serverChildren,
    entries: [],
    measurements: [],
    timers,
    selectedChildId: '1',
    lastFeed: {},
    incompleteSlices: {},
  });

  it('keeps a timer started mid-refresh while its create POST is still pending, with no double-POST or orphan delete', async () => {
    let resolveLoad!: (data: unknown) => void;
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      (_c, timer, childServerId) =>
        new Promise((res) => {
          h.timerPushed.push({ timer, childServerId });
          resolvePost = res;
        }),
    );

    const refreshing = s().refresh();
    await flush();

    // User clicks "Start timer" while refresh GET is still in flight.
    s().startQuickTimer();
    expect(s().timers).toHaveLength(1);
    const localId = s().timers[0].id;

    // Stale refresh GET resolves with [] BEFORE create POST completes.
    resolveLoad(emptyLoad([]));
    await refreshing;
    await flush();

    // Timer survived the refresh, and refresh()'s post-pull flushUnsynced did NOT fire a second POST.
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].id).toBe(localId);
    expect(h.timerPushed).toHaveLength(1);

    // Now create POST finishes: stamps serverId on the surviving timer with no orphan DELETE.
    resolvePost(42);
    await flush();
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0]).toMatchObject({ id: localId, serverId: 42 });
    expect(h.timerDeleted).toEqual([]);
  });

  it('keeps a timer started mid-refresh even when its create POST resolves BEFORE the stale GET returns', async () => {
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    const refreshing = s().refresh();
    await flush();

    // Start timer and let its create POST finish (stamping serverId: 555) while GET is still pending.
    s().startQuickTimer();
    await flush();
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].serverId).toBe(555);

    // Pre-POST stale GET now returns []: must NOT drop the newly created synced timer.
    resolveLoad(emptyLoad([]));
    await refreshing;
    await flush();

    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].serverId).toBe(555);
  });

  it('keeps a timer started mid-refresh when the refresh fails (offline catch path)', async () => {
    let rejectLoad!: (e: Error) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((_res, rej) => (rejectLoad = rej)) as never);

    const refreshing = s().refresh();
    await flush();

    s().startQuickTimer();
    const localId = s().timers[0].id;

    rejectLoad(new Error('network timeout'));
    await refreshing;

    expect(s().offline).toBe(true);
    expect(s().timers.map((t) => t.id)).toEqual([localId]);
  });

  it('still drops a previously synced timer deleted on another device', async () => {
    const synced: Timer = {
      id: 't-old',
      serverId: 77,
      childId: 'localMira',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [synced] });
    vi.mocked(loadFromServer).mockResolvedValueOnce(emptyLoad([]));

    await s().refresh();

    expect(s().timers).toEqual([]);
  });

  it('does not resurrect a synced timer discarded mid-refresh when stale GET still includes it', async () => {
    const synced: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [synced] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    const refreshing = s().refresh();
    await flush();

    s().discardTimer('t-77');
    expect(s().timers).toEqual([]);

    resolveLoad(emptyLoad([{ ...synced, id: 'tsrv77', childId: '1' }]));
    await refreshing;

    expect(s().timers).toEqual([]);
  });

  it('does not revert an edit to a synced timer made mid-refresh when stale GET returns the old copy', async () => {
    const synced: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'feeding',
      saveAs: 'feeding',
      name: 'Feeding',
      start: NOW - 10 * M,
    };
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [synced] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    const refreshing = s().refresh();
    await flush();

    s().setTimerSaveAs('t-77', 'sleep');
    expect(s().timers[0].saveAs).toBe('sleep');

    resolveLoad(emptyLoad([{ ...synced, id: 'tsrv77', childId: '1' }]));
    await refreshing;

    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].saveAs).toBe('sleep');
  });

  it('deduplicates when a racing GET sees a newly POSTed timer before the create POST response resolves', async () => {
    let resolveLoad!: (data: unknown) => void;
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      (_c, timer, childServerId) =>
        new Promise((res) => {
          h.timerPushed.push({ timer, childServerId });
          resolvePost = res;
        }),
    );

    const refreshing = s().refresh();
    await flush();

    s().startQuickTimer();
    const localId = s().timers[0].id;
    const start = s().timers[0].start;

    // GET saw the timer on the server before POST's HTTP response arrived at the client.
    resolveLoad(
      emptyLoad([
        { id: 'tsrv88', serverId: 88, childId: '1', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start },
      ]),
    );
    await refreshing;
    await flush();

    resolvePost(88);
    await flush();

    expect(s().timers).toHaveLength(1);
    expect(s().timers[0]).toMatchObject({ id: localId, serverId: 88 });
  });

  it('cleans up both the server orphan and any racing GET copy if a timer is discarded before its create POST resolves', async () => {
    let resolveLoad!: (data: unknown) => void;
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      (_c, timer, childServerId) =>
        new Promise((res) => {
          h.timerPushed.push({ timer, childServerId });
          resolvePost = res;
        }),
    );

    const refreshing = s().refresh();
    await flush();

    s().startQuickTimer();
    const localId = s().timers[0].id;
    const start = s().timers[0].start;

    resolveLoad(
      emptyLoad([
        { id: 'tsrv89', serverId: 89, childId: '1', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start },
      ]),
    );
    await refreshing;

    s().discardTimer(localId);
    resolvePost(89);
    await flush();

    expect(s().timers).toEqual([]);
    expect(h.timerDeleted).toContain(89);
  });

  it('replays an edit made while a new timer create POST is still in flight', async () => {
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      (_c, timer, childServerId) =>
        new Promise((res) => {
          h.timerPushed.push({ timer, childServerId });
          resolvePost = res;
        }),
    );

    s().startQuickTimer();
    const localId = s().timers[0].id;
    // User switches saveAs before the create POST returns (serverId is still undefined).
    s().setTimerSaveAs(localId, 'sleep');
    expect(h.timerUpdated).toHaveLength(0);

    resolvePost(91);
    await flush();

    expect(s().timers[0]).toMatchObject({ id: localId, serverId: 91, saveAs: 'sleep' });
    expect(h.timerUpdated).toHaveLength(1);
    expect(h.timerUpdated[0]).toMatchObject({ serverId: 91, saveAs: 'sleep' });
  });

  it('does not resurrect a timer queued for offline deletion when reconnect refresh pulls before flushPendingOps', async () => {
    const serverCopy: Timer = {
      id: 'tsrv66',
      serverId: 66,
      childId: '1',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    h.pendingOps = [{ op: 'delete', entity: 'timer', serverId: 66 }];
    vi.mocked(loadFromServer).mockResolvedValueOnce(emptyLoad([serverCopy]));

    await s().refresh({ push: false });

    expect(s().timers).toEqual([]);
  });

  it('assigns distinct ids when startQuickTimer is tapped twice in the same millisecond', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });

      s().startQuickTimer();
      s().startQuickTimer();

      expect(s().timers).toHaveLength(2);
      expect(s().timers[0].id).not.toBe(s().timers[1].id);
      await flush();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('keeps a timer started during adopt() post-upload reload', async () => {
    const localChild: Child = { id: 'localT', first: 'Tia', last: '', birth: NOW, color: '#fff' };
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [localChild],
      selectedChildId: 'localT',
      timers: [],
    });
    vi.mocked(serverHasData).mockResolvedValueOnce(false);
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => (c.serverId == null ? { ...c, serverId: 501 } : c)),
      entries: state.entries,
      measurements: state.measurements,
    }));
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    const adopting = s().adopt('https://new.lan', 'tok');
    await flush();

    // User dismissed the adopt sheet and started a timer while adopt's reload was in flight.
    s().startQuickTimer();
    const localId = s().timers[0].id;

    resolveLoad({
      treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Tia', last: '', birth: NOW }],
      entries: [],
      measurements: [],
      selectedChildId: '501',
      lastFeed: {},
      timers: [],
    });
    const res = await adopting;

    expect(res).toEqual({ status: 'done' });
    expect(s().timers.map((t) => t.id)).toEqual([localId]);
  });

  it('does not resurrect a timer whose pre-refresh in-flight DELETE settles before loadFromServer resolves', async () => {
    const synced: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    let resolveDelete!: () => void;
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [synced] });
    vi.mocked(deleteTimerFromServer).mockImplementationOnce(
      (_c, serverId) =>
        new Promise<void>((res) => {
          h.timerDeleted.push(serverId);
          resolveDelete = res;
        }),
    );
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    // DELETE starts BEFORE refresh() is called.
    s().discardTimer('t-77');
    expect(s().timers).toEqual([]);

    const refreshing = s().refresh({ push: false });
    await flush();

    // DELETE finishes and decrements in-flight tracking BEFORE the stale GET returns.
    resolveDelete();
    await flush();

    resolveLoad(emptyLoad([{ ...synced, id: 'tsrv77', childId: '1' }]));
    await refreshing;

    expect(s().timers).toEqual([]);
  });

  it('does not revert an edit whose pre-refresh in-flight PATCH settles before loadFromServer resolves', async () => {
    const synced: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'feeding',
      saveAs: 'feeding',
      name: 'Feeding',
      start: NOW - 10 * M,
    };
    let resolvePatch!: () => void;
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [synced] });
    vi.mocked(updateTimerOnServer).mockImplementationOnce(
      (_c, timer) =>
        new Promise<void>((res) => {
          h.timerUpdated.push(timer);
          resolvePatch = res;
        }),
    );
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    // PATCH starts BEFORE refresh() is called.
    s().setTimerSaveAs('t-77', 'sleep');
    expect(s().timers[0].saveAs).toBe('sleep');

    const refreshing = s().refresh({ push: false });
    await flush();

    // PATCH settles BEFORE the stale GET returns the old pre-edit copy.
    resolvePatch();
    await flush();

    resolveLoad(emptyLoad([{ ...synced, id: 'tsrv77', childId: '1' }]));
    await refreshing;

    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].saveAs).toBe('sleep');
  });

  it('does not resurrect a timer when flushPendingOps starts before refresh and finishes deleting before loadFromServer resolves', async () => {
    const serverCopy: Timer = {
      id: 'tsrv66',
      serverId: 66,
      childId: '1',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    let resolveDelete!: () => void;
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    h.pendingOps = [{ op: 'delete', entity: 'timer', serverId: 66 }];
    vi.mocked(deleteTimerFromServer).mockImplementationOnce(
      (_c, serverId) =>
        new Promise<void>((res) => {
          h.timerDeleted.push(serverId);
          resolveDelete = res;
        }),
    );
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    // Foreground reconnect path: flushPendingOps kicks off milliseconds before refresh().
    const flushing = s().flushPendingOps();
    await flush();
    const refreshing = s().refresh({ push: false });
    await flush();

    // Replay finishes AND removes the pending op from disk before the stale GET returns.
    resolveDelete();
    await flushing;
    expect(h.pendingOps).toEqual([]);

    resolveLoad(emptyLoad([serverCopy]));
    await refreshing;

    expect(s().timers).toEqual([]);
  });

  it('does not revert a timer edit when flushPendingOps starts before refresh and finishes updating before loadFromServer resolves', async () => {
    const edited: Timer = {
      id: 't-66',
      serverId: 66,
      childId: 'localMira',
      activity: 'feeding',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    const staleServerCopy: Timer = {
      id: 'tsrv66',
      serverId: 66,
      childId: '1',
      activity: 'feeding',
      saveAs: 'feeding',
      name: 'Feeding',
      start: NOW - 10 * M,
    };
    let resolvePatch!: () => void;
    let resolveLoad!: (data: unknown) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [edited] });
    h.pendingOps = [{ op: 'update', entity: 'timer', payload: edited }];
    vi.mocked(updateTimerOnServer).mockImplementationOnce(
      (_c, timer) =>
        new Promise<void>((res) => {
          h.timerUpdated.push(timer);
          resolvePatch = res;
        }),
    );
    vi.mocked(loadFromServer).mockImplementationOnce(() => new Promise((res) => (resolveLoad = res)) as never);

    const flushing = s().flushPendingOps();
    await flush();
    const refreshing = s().refresh({ push: false });
    await flush();

    resolvePatch();
    await flushing;
    expect(h.pendingOps).toEqual([]);

    resolveLoad(emptyLoad([staleServerCopy]));
    await refreshing;

    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].saveAs).toBe('sleep');
  });

  it('queues orphan delete in pendingOps when a timer is discarded mid-POST and the orphan DELETE fails', async () => {
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      (_c, timer, childServerId) =>
        new Promise((res) => {
          h.timerPushed.push({ timer, childServerId });
          resolvePost = res;
        }),
    );
    vi.mocked(deleteTimerFromServer).mockRejectedValueOnce(new Error('network blip'));

    s().startQuickTimer();
    const localId = s().timers[0].id;
    const start = s().timers[0].start;
    s().discardTimer(localId);

    resolvePost(95);
    await flush();

    expect(h.pendingOps).toEqual([{ op: 'delete', entity: 'timer', serverId: 95 }]);

    vi.mocked(loadFromServer).mockResolvedValueOnce(
      emptyLoad([
        { id: 'tsrv95', serverId: 95, childId: '1', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start },
      ]),
    );
    await s().refresh({ push: false });

    expect(s().timers).toEqual([]);
  });

  it('queues orphan delete in pendingOps without firing DELETE when a timer is discarded mid-POST and app goes offline', async () => {
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [] });
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      (_c, timer, childServerId) =>
        new Promise((res) => {
          h.timerPushed.push({ timer, childServerId });
          resolvePost = res;
        }),
    );

    s().startQuickTimer();
    const localId = s().timers[0].id;
    const start = s().timers[0].start;
    s().discardTimer(localId);
    s().setOffline(true);

    resolvePost(96);
    await flush();

    expect(h.timerDeleted).toEqual([]);
    expect(h.pendingOps).toEqual([{ op: 'delete', entity: 'timer', serverId: 96 }]);

    useAppStore.setState({ offline: false, simulateOffline: false });
    vi.mocked(loadFromServer).mockResolvedValueOnce(
      emptyLoad([
        { id: 'tsrv96', serverId: 96, childId: '1', activity: 'feeding', saveAs: 'feeding', name: 'Feeding', start },
      ]),
    );
    await s().refresh({ push: false });

    expect(s().timers).toEqual([]);
  });

  it('same-origin connect() after 401 respects queued timer delete and edit in pendingOps before flushPendingOps finishes', async () => {
    const edited77: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'feeding',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    const serverCopy66: Timer = {
      id: 'tsrv66',
      serverId: 66,
      childId: '1',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 15 * M,
    };
    const staleServerCopy77: Timer = {
      id: 'tsrv77',
      serverId: 77,
      childId: '1',
      activity: 'feeding',
      saveAs: 'feeding',
      name: 'Feeding',
      start: NOW - 10 * M,
    };
    let resolveDelete!: () => void;
    let resolvePatch!: () => void;
    h.entityOrigin = 'http://x';
    h.pendingOps = [
      { op: 'delete', entity: 'timer', serverId: 66 },
      { op: 'update', entity: 'timer', payload: edited77 },
    ];
    useAppStore.setState({
      connection: null,
      connected: false,
      children: [mira],
      selectedChildId: 'localMira',
      timers: [edited77],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce(emptyLoad([serverCopy66, staleServerCopy77]));
    vi.mocked(deleteTimerFromServer).mockImplementationOnce(
      (_c, serverId) =>
        new Promise<void>((res) => {
          h.timerDeleted.push(serverId);
          resolveDelete = res;
        }),
    );
    vi.mocked(updateTimerOnServer).mockImplementationOnce(
      (_c, timer) =>
        new Promise<void>((res) => {
          h.timerUpdated.push(timer);
          resolvePatch = res;
        }),
    );

    await s().connect('http://x', 't2');

    // Before flushPendingOps settles, neither timer 66 is resurrected nor timer 77 reverted.
    expect(s().timers.map((t) => t.serverId)).toEqual([77]);
    expect(s().timers[0].saveAs).toBe('sleep');

    await flush();
    resolveDelete();
    await flush();
    resolvePatch();
    await flush();

    expect(h.timerDeleted).toEqual([66]);
    expect(h.timerUpdated).toHaveLength(1);
    expect(h.pendingOps).toEqual([]);
  });

  it('disconnect while timer DELETE, PATCH, and create POST are in flight does not leak into post-disconnect pendingOps', async () => {
    const t77: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    const t78: Timer = {
      id: 't-78',
      serverId: 78,
      childId: 'localMira',
      activity: 'feeding',
      saveAs: 'feeding',
      name: 'Feeding',
      start: NOW - 8 * M,
    };
    let rejectDelete!: (e: Error) => void;
    let rejectPatch!: (e: Error) => void;
    let resolvePost!: (id: number) => void;
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [t77, t78] });
    vi.mocked(deleteTimerFromServer).mockImplementationOnce(
      () => new Promise<void>((_res, rej) => (rejectDelete = rej)),
    );
    vi.mocked(updateTimerOnServer).mockImplementationOnce(
      () => new Promise<void>((_res, rej) => (rejectPatch = rej)),
    );
    vi.mocked(pushTimerToServer).mockImplementationOnce(
      () => new Promise<number>((res) => (resolvePost = res)),
    );

    s().discardTimer('t-77');
    s().setTimerSaveAs('t-78', 'sleep');
    s().startQuickTimer();
    const quickId = s().timers.find((t) => t.serverId == null)!.id;
    s().discardTimer(quickId);

    s().disconnect();

    rejectDelete(new Error('net'));
    rejectPatch(new Error('net'));
    resolvePost(99);
    await flush();

    expect(h.pendingOps).toEqual([]);
    expect(h.timerDeleted).toEqual([]);
    expect(s().timers).toEqual([]);
  });

  it('cross-origin connect() while timer DELETE/PATCH is in flight does not leak into the new session pendingOps', async () => {
    const t77: Timer = {
      id: 't-77',
      serverId: 77,
      childId: 'localMira',
      activity: 'sleep',
      saveAs: 'sleep',
      name: 'Sleep',
      start: NOW - 10 * M,
    };
    const t78: Timer = {
      id: 't-78',
      serverId: 78,
      childId: 'localMira',
      activity: 'feeding',
      saveAs: 'feeding',
      name: 'Feeding',
      start: NOW - 8 * M,
    };
    let rejectDelete!: (e: Error) => void;
    let rejectPatch!: (e: Error) => void;
    h.entityOrigin = 'http://x';
    useAppStore.setState({ children: [mira], selectedChildId: 'localMira', timers: [t77, t78] });
    vi.mocked(deleteTimerFromServer).mockImplementationOnce(
      () => new Promise<void>((_res, rej) => (rejectDelete = rej)),
    );
    vi.mocked(updateTimerOnServer).mockImplementationOnce(
      () => new Promise<void>((_res, rej) => (rejectPatch = rej)),
    );
    vi.mocked(loadFromServer).mockResolvedValueOnce(emptyLoad([]));

    s().discardTimer('t-77');
    s().setTimerSaveAs('t-78', 'sleep');

    await s().connect('https://other.lan', 'tok2');

    rejectDelete(new Error('net'));
    rejectPatch(new Error('net'));
    await flush();

    expect(h.pendingOps).toEqual([]);
    expect(s().timers).toEqual([]);
  });
});

describe('feeding extras', () => {
  it('breastfeed "both" records the start side as a tag + the intake level in amount', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'both', startSide: 'right', amount: 3 });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.method).toBe('both');
    expect(e.tags).toContain('right');
    // The level stays a plain number locally; only the API layer turns it into
    // a tag, so the start side is the only tag folded in here.
    expect(e.amount).toBe(3);
    expect(e.tags).toEqual(['right']);
  });
});

// `amount` means an intake level, a liquid volume, or a solid mass depending on
// `feedAmountKind`, so a draft that crosses any of those boundaries mid-sheet must
// not carry its old number over: 3 ("A lot") is not 3 ml, and 90 ml is not 90 g.
describe('feeding draft: amount clears when the feedAmountKind boundary is crossed', () => {
  it('drops an intake level when the feed becomes a volume', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'left', amount: 2 });
    s().setTE({ method: 'bottle' });
    expect(s().te.amount).toBeUndefined();
    s().save();
    expect((s().entries[0] as Extract<Entry, { type: 'feeding' }>).amount).toBeNull();
  });

  it('drops a volume when the feed becomes an intake level', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'formula', method: 'bottle', amount: 90 });
    s().setTE({ feedType: 'breast', method: 'left' });
    expect(s().te.amount).toBeUndefined();
    s().save();
    expect((s().entries[0] as Extract<Entry, { type: 'feeding' }>).amount).toBeNull();
  });

  it('drops a liquid volume when switching to solid food, and vice versa', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'formula', method: 'bottle', amount: 90 });
    s().setTE({ feedType: 'solid' });
    expect(s().te.amount).toBeUndefined();

    s().setTE({ method: 'parent', amount: 60 });
    s().setTE({ feedType: 'formula' });
    expect(s().te.amount).toBeUndefined();
  });

  it('drops an intake level when switching to solid food, and vice versa', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'left', amount: 2 });
    s().setTE({ feedType: 'solid' });
    expect(s().te.amount).toBeUndefined();

    s().setTE({ method: 'parent', amount: 60 });
    s().setTE({ feedType: 'breast', method: 'left' });
    expect(s().te.amount).toBeUndefined();
  });

  it('keeps the amount when the change stays on the same side of the line', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'left', amount: 2 });
    s().setTE({ method: 'both' }); // still at the breast
    expect(s().te.amount).toBe(2);

    s().setTE({ feedType: 'formula', method: 'bottle', amount: 90 });
    s().setTE({ feedType: 'fortified' }); // still a bottle volume
    expect(s().te.amount).toBe(90);

    s().setTE({ feedType: 'solid', method: 'parent', amount: 60 });
    s().setTE({ method: 'self' }); // still solid food
    expect(s().te.amount).toBe(60);
  });

  it('honours an amount named in the same patch as the crossing', () => {
    // Setting the whole shape at once (as the timer editor does) states the
    // amount for where the draft is landing, so it is not second-guessed.
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'left', amount: 2 });
    s().setTE({ feedType: 'formula', method: 'bottle', amount: 120 });
    expect(s().te.amount).toBe(120);

    s().setTE({ feedType: 'solid', method: 'parent', amount: 50 });
    expect(s().te.amount).toBe(50);
  });

  it('leaves other activities alone', () => {
    s().openSheet('pumping');
    s().setTE({ amount: 90, method: 'both' });
    expect(s().te.amount).toBe(90);
  });
});

describe('diaper amount', () => {
  it('saves a solid diaper amount (Medium = 2)', () => {
    s().openSheet('diaper');
    s().setTE({ solid: true, amount: 2 });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'diaper' }>;
    expect(e.amount).toBe(2);
  });

  it('drops the amount when the diaper is not solid (wet only)', () => {
    s().openSheet('diaper');
    s().setTE({ wet: true, solid: false, amount: 2 });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'diaper' }>;
    expect(e.amount).toBeNull();
  });
});

describe('per-entry notes', () => {
  it('save() writes a trimmed notes onto a feeding entry', () => {
    s().openSheet('feeding');
    s().setTE({ notes: '  fussy at the end  ' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.notes).toBe('fussy at the end');
  });

  it('save() omits notes when blank (whitespace trims to undefined)', () => {
    s().openSheet('sleep');
    s().setTE({ notes: '   ' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.notes).toBeUndefined();
  });

  it('save() never puts notes on a bath entry (bath excluded)', () => {
    s().openSheet('bath');
    s().setTE({ notes: 'should be ignored' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'bath' }>;
    expect((e as { notes?: string }).notes).toBeUndefined();
  });

  it('openEdit prefills notes from the entry', () => {
    useAppStore.setState({
      entries: [
        { id: 'tummy-1', serverId: 3, childId: 'c1', type: 'tummy', start: NOW - 20 * M, end: NOW - 5 * M, milestone: 'rolled', notes: 'on the mat', tags: [] },
      ],
    });
    s().openEdit('tummy-1');
    expect(s().te.notes).toBe('on the mat');
  });

  it('edit round-trip: openEdit prefills, edited notes survives save', () => {
    useAppStore.setState({
      entries: [
        { id: 'pumping-1', serverId: 4, childId: 'c1', type: 'pumping', start: NOW - 15 * M, end: NOW, amount: 90, notes: 'left side', tags: [] },
      ],
    });
    s().openEdit('pumping-1');
    expect(s().te.notes).toBe('left side');
    s().setTE({ notes: 'both sides now' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'pumping' }>;
    expect(e.notes).toBe('both sides now');
  });
});

describe('adjustTimerStart', () => {
  it('shifts a timer start earlier', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 10 * M, saveAs: 'sleep' }],
    });
    s().adjustTimerStart('t1', -5);
    expect(s().timers[0].start).toBe(NOW - 15 * M);
  });
});

describe('setTimerStart', () => {
  it('sets an exact start, clamped to now', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 10 * M, saveAs: 'sleep' }],
    });
    s().setTimerStart('t1', NOW - 37 * M);
    expect(s().timers[0].start).toBe(NOW - 37 * M);
    s().setTimerStart('t1', Date.now() + 60 * M);
    expect(s().timers[0].start).toBeLessThanOrEqual(Date.now());
  });
});

describe('time-entry: keep last two selected', () => {
  it('pinning Start derives Lasted (start+end both set)', () => {
    s().openSheet('feeding'); // active {end, lasted}, derived start
    s().setStartedAt(NOW - 40 * M);
    expect(s().te.order?.[2]).toBe('lasted');
    expect(teStart(s().te, NOW)).toBe(NOW - 40 * M);
    expect(teEnd(s().te, NOW)).toBe(NOW);
  });

  it('setEndedAbs pins an exact end and clears the relative pick', () => {
    s().openSheet('feeding'); // end=now (agoMin 0), lasted=default, start derived
    s().setEndedAbs(NOW - 13 * M);
    expect(s().te.endAbs).toBe(NOW - 13 * M);
    expect(s().te.endAgoMin).toBeUndefined();
    expect(teEnd(s().te, NOW)).toBe(NOW - 13 * M);
  });

  it('with start+end both pinned, re-pinning one endpoint keeps the other fixed', () => {
    s().openSheet('feeding');
    s().setStartedAt(NOW - 40 * M);
    s().setEndedAbs(NOW - 10 * M); // active {end, start}, derived lasted = 30
    s().setStartedAt(NOW - 47 * M);
    expect(teEnd(s().te, NOW)).toBe(NOW - 10 * M);
    expect(teStart(s().te, NOW)).toBe(NOW - 47 * M);
    expect(s().te.order?.[2]).toBe('lasted');
  });

  it('an Ended chip after setEndedAbs clears the absolute pin', () => {
    s().openSheet('feeding');
    s().setEndedAbs(NOW - 13 * M);
    s().setEnded(15);
    expect(s().te.endAbs).toBeUndefined();
    expect(teEnd(s().te, NOW)).toBe(NOW - 15 * M);
  });

  it('with lasted+end active, nudging start moves only start and re-derives lasted', () => {
    s().openSheet('feeding');
    s().setLasted(20); // active {lasted, end@now}, start derived (= now-20)
    s().setStartedAt(NOW - 50 * M);
    expect(teStart(s().te, NOW)).toBe(NOW - 50 * M);
    expect(teEnd(s().te, NOW)).toBe(NOW);
    expect(teDurationMin(s().te, NOW)).toBe(50);
    expect(s().te.order?.[2]).toBe('lasted');
    expect(isActive(s().te.order, 'lasted')).toBe(false);
  });

  it('with lasted+start active, nudging end moves only end and re-derives lasted', () => {
    s().openSheet('feeding');
    s().setStartedAt(NOW - 60 * M); // pin start (freezes end, lasted becomes derived)
    s().setLasted(30); // active {lasted, start}, end derived (= now-30)
    s().setEndedAbs(NOW - 5 * M);
    expect(teEnd(s().te, NOW)).toBe(NOW - 5 * M);
    expect(teStart(s().te, NOW)).toBe(NOW - 60 * M);
    expect(teDurationMin(s().te, NOW)).toBe(55);
    expect(s().te.order?.[2]).toBe('lasted');
  });
});

describe('edit a running timer', () => {
  it('openTimerEdit prefills from the timer and shows the ongoing editing view', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    expect(s().sheet?.type).toBe('sleep');
    expect(s().fromTimerId).toBe('t1');
    expect(s().te.startAbs).toBe(NOW - 40 * M);
    // a running timer must render the ongoing view (editable start, live "now"
    // end), not dead end/lasted pills
    expect(s().te.ongoing).toBe(true);
  });

  it('pressing the sheet\'s save button (save()) on a timer-edit keeps the timer running instead of stopping it', () => {
    // Regression: editing a running timer used to fall into save()'s normal
    // "consume into an entry" path, because openTimerEdit sets ongoing:false.
    // save() must detect fromTimerId and delegate to saveTimerDetails.
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    s().save();
    expect(s().timers).toHaveLength(1);
    expect(s().entries).toHaveLength(0);
    expect(s().sheet).toBeNull();
    expect(s().fromTimerId).toBeNull();
  });

  it('closing the timer-edit sheet keeps the timer running', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'feeding', name: 'Feeding', start: NOW - 10 * M, saveAs: 'feeding' }],
    });
    s().openTimerEdit('t1');
    s().closeSheet();
    expect(s().sheet).toBeNull();
    expect(s().timers).toHaveLength(1);
    expect(s().fromTimerId).toBeNull();
  });

  it('editing the end to an earlier time then saving stops the timer and logs an entry at that end', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    s().setEndedAbs(NOW - 5 * M); // pin an earlier end; flips ongoing:false
    s().save();
    expect(s().timers).toHaveLength(0);
    expect(s().entries).toHaveLength(1);
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.start).toBe(NOW - 40 * M); // original timer start preserved
    expect(e.end).toBe(NOW - 5 * M);
    expect(s().fromTimerId).toBeNull();
  });

  it('editing the end then tapping Still running keeps the timer live and creates no entry', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    s().setEndedAbs(NOW - 5 * M);
    s().setOngoing(); // "Still running": back to live
    s().save();
    expect(s().timers).toHaveLength(1);
    expect(s().entries).toHaveLength(0);
    expect(s().timers[0].start).toBe(NOW - 40 * M);
    expect(s().sheet).toBeNull();
    expect(s().fromTimerId).toBeNull();
  });

  it('tapping Now on the end then saving stops the timer and logs an entry ending at now', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 40 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    s().setEnded(0); // "Now" chip: end at now, clears endAbs, flips ongoing:false
    s().save();
    expect(s().timers).toHaveLength(0);
    expect(s().entries).toHaveLength(1);
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.start).toBe(NOW - 40 * M); // original timer start preserved
    expect(e.end).toBe(NOW);
    expect(s().te.endAbs).toBeUndefined();
    expect(s().fromTimerId).toBeNull();
  });
});

describe('saveTimerDetails: persisting edits to a running timer', () => {
  const feedingTimer = (id: string): Timer => ({
    id,
    activity: 'feeding',
    name: 'Feeding',
    start: NOW - 12 * M,
    saveAs: 'feeding',
  });

  it('writes amount + side onto the Timer and keeps it running (not converted to an entry)', () => {
    useAppStore.setState({ timers: [feedingTimer('t1')] });
    s().openTimerEdit('t1');
    s().setTE({ feedType: 'breast', method: 'both', startSide: 'right', amount: 45 });
    s().saveTimerDetails();
    expect(s().timers).toHaveLength(1);
    expect(s().entries).toHaveLength(0);
    const tm = s().timers[0];
    expect(tm.amount).toBe(45);
    expect(tm.startSide).toBe('right');
    expect(tm.method).toBe('both');
    expect(s().sheet).toBeNull();
    expect(s().fromTimerId).toBeNull();
  });

  it('persists via the store subscribe (AsyncStorage-backed)', () => {
    useAppStore.setState({ timers: [feedingTimer('t1')] });
    vi.mocked(saveTimers).mockClear();
    s().openTimerEdit('t1');
    s().setTE({ amount: 45 });
    s().saveTimerDetails();
    expect(saveTimers).toHaveBeenCalled();
  });

  it('reopening the editor shows the previously saved details', () => {
    useAppStore.setState({ timers: [feedingTimer('t1')] });
    s().openTimerEdit('t1');
    s().setTE({ feedType: 'breast', method: 'both', startSide: 'right', amount: 45 });
    s().saveTimerDetails();
    s().openTimerEdit('t1');
    expect(s().te.amount).toBe(45);
    expect(s().te.startSide).toBe('right');
    expect(s().te.method).toBe('both');
    expect(s().te.feedType).toBe('breast');
  });

  it('stopTimer uses the saved amount/side instead of hard-coded defaults', () => {
    useAppStore.setState({ timers: [feedingTimer('t1')] });
    s().openTimerEdit('t1');
    s().setTE({ feedType: 'formula', method: 'bottle', amount: 120 });
    s().saveTimerDetails();
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.feedType).toBe('formula');
    expect(e.method).toBe('bottle');
    expect(e.amount).toBe(120);
  });

  it('stopTimer folds a saved breastfeeding "both" startSide into the tags, like a normal save', () => {
    useAppStore.setState({ timers: [feedingTimer('t1')] });
    s().openTimerEdit('t1');
    s().setTE({ feedType: 'breast', method: 'both', startSide: 'left' });
    s().saveTimerDetails();
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.tags).toContain('left');
  });

  it('carries a note typed while editing a running timer through saveTimerDetails → reopen → stopTimer', () => {
    useAppStore.setState({ timers: [feedingTimer('t1')] });
    s().openTimerEdit('t1');
    s().setTE({ notes: '  spit up a little  ' });
    s().saveTimerDetails();
    expect(s().timers[0].notes).toBe('spit up a little');
    s().openTimerEdit('t1');
    expect(s().te.notes).toBe('spit up a little');
    s().saveTimerDetails();
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.notes).toBe('spit up a little');
  });

  it('carries a note through a sleep timer stop (buildSleepEntry path)', () => {
    useAppStore.setState({
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: NOW - 30 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    s().setTE({ notes: 'down easy' });
    s().saveTimerDetails();
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.type).toBe('sleep');
    expect(e.notes).toBe('down easy');
  });

  it('a timer with no saved metadata and no feeding history stops as the breast default Edit shows', () => {
    useAppStore.setState({ timers: [feedingTimer('t2')] });
    s().stopTimer('t2');
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.feedType).toBe('breast');
    expect(e.method).toBe('right'); // LAST_FEED_DEFAULT's 'left', alternated
    expect(e.amount).toBeNull();
    expect(e.tags).toEqual([]);
  });

  it('sleep: saved nap flag survives reopen and stopTimer (regression guard for the no-metadata default too)', () => {
    useAppStore.setState({
      timers: [{ id: 't3', activity: 'sleep', name: 'Sleep', start: NOW - 5 * M, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t3');
    s().setTE({ nap: false });
    s().saveTimerDetails();
    s().openTimerEdit('t3');
    expect(s().te.nap).toBe(false);
    s().stopTimer('t3');
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.nap).toBe(false);
  });

  it('pumping: saved amount/method survive reopen and stopTimer', () => {
    useAppStore.setState({
      timers: [{ id: 't4', activity: 'pumping', name: 'Pumping', start: NOW - 5 * M, saveAs: 'pumping' }],
    });
    s().openTimerEdit('t4');
    s().setTE({ amount: 150, method: 'left' });
    s().saveTimerDetails();
    s().openTimerEdit('t4');
    expect(s().te.amount).toBe(150);
    expect(s().te.method).toBe('left');
    s().stopTimer('t4');
    const e = s().entries[0] as Extract<Entry, { type: 'pumping' }>;
    expect(e.amount).toBe(150);
    expect(e.method).toBe('left');
  });

  it('tummy: persists the milestone it claims to save (no false "Details saved" for a no-op)', () => {
    useAppStore.setState({
      timers: [{ id: 't5', activity: 'tummy', name: 'Tummy time', start: NOW - 5 * M, saveAs: 'tummy' }],
    });
    s().openTimerEdit('t5');
    s().setTE({ milestone: 'lifted head' });
    s().saveTimerDetails();
    expect(s().timers).toHaveLength(1);
    expect(s().entries).toHaveLength(0);
    // the toast claims a save happened, so something must actually be persisted
    expect(s().timers[0].milestone).toBe('lifted head');
    expect(s().toast).toBe('Details saved');
    s().openTimerEdit('t5');
    expect(s().te.milestone).toBe('lifted head');
    s().stopTimer('t5');
    const e = s().entries[0] as Extract<Entry, { type: 'tummy' }>;
    expect(e.milestone).toBe('lifted head');
  });

  it('persists an edited start time onto the running timer', () => {
    useAppStore.setState({ timers: [feedingTimer('t6')] });
    s().openTimerEdit('t6');
    s().setStartedAt(NOW - 40 * M);
    s().saveTimerDetails();
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].start).toBe(NOW - 40 * M);
    s().openTimerEdit('t6');
    expect(s().te.startAbs).toBe(NOW - 40 * M);
  });

  it('tapping "Now" while editing a running timer resets and persists its start (ongoing stays true)', () => {
    useAppStore.setState({ timers: [feedingTimer('t6b')] });
    s().openTimerEdit('t6b');
    s().setStartedAt(NOW, 'now'); // the "Now" chip
    expect(s().te.startAnchor).toBe('now');
    expect(s().te.ongoing).toBe(true);
    s().saveTimerDetails();
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0].start).toBe(NOW);
  });

  it('leaves the start unchanged when it was not edited', () => {
    useAppStore.setState({ timers: [feedingTimer('t7')] });
    s().openTimerEdit('t7');
    s().setTE({ amount: 30 });
    s().saveTimerDetails();
    expect(s().timers[0].start).toBe(NOW - 12 * M);
  });

  it('setTimerLasted keeps the fixed start and derives the end (start + X)', () => {
    useAppStore.setState({ timers: [feedingTimer('t9')] }); // start NOW - 12m
    s().openTimerEdit('t9');
    s().setTimerLasted(45);
    expect(s().te.ongoing).toBe(false);
    expect(s().te.startAbs).toBe(NOW - 12 * M); // start NOT rewritten
    expect(s().te.durationMin).toBe(45);
    expect(s().te.order?.[2]).toBe('end'); // end is the derived point
  });

  it('nudging the end after setTimerLasted moves only the end; the real start stays fixed', () => {
    useAppStore.setState({ timers: [feedingTimer('t9c')] }); // real start NOW - 12m
    s().openTimerEdit('t9c');
    s().setTimerLasted(45); // active {lasted, start}, end derived (= start + 45)
    s().setEndedAbs(NOW - 2 * M); // fine-tuning the end must overrule the lasted estimate
    expect(teStart(s().te, NOW)).toBe(NOW - 12 * M);
    expect(teEnd(s().te, NOW)).toBe(NOW - 2 * M);
    expect(teDurationMin(s().te, NOW)).toBe(10);
    expect(s().te.order?.[2]).toBe('lasted');
  });

  it('Save with a chosen length stops the timer into a fixed-start entry', () => {
    useAppStore.setState({ timers: [feedingTimer('t9b')] });
    s().openTimerEdit('t9b');
    s().setTE({ amount: 60, method: 'both', startSide: 'right' });
    s().setTimerLasted(45);
    s().save();
    expect(s().timers).toHaveLength(0);
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.type).toBe('feeding');
    expect(e.start).toBe(NOW - 12 * M); // fixed start preserved
    expect(e.end).toBe(NOW - 12 * M + 45 * M); // end = start + 45m
    expect(e.amount).toBe(60);
    expect(e.method).toBe('both');
    expect(e.tags).toContain('right'); // "both" folds the starting side into a tag
    expect(s().sheet).toBeNull();
  });

  it('stopping via "lasted X" files the entry against the timer\'s child, not the selection', async () => {
    // The Timers tab lists every child's timers with no per-child filter, so
    // stopping a sibling's timer while another child is selected is routine.
    // save()'s timer-stop path used to file it under the selection, because
    // `existing` is null for a brand-new entry.
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
      children: [
        { id: 'localMira', serverId: 11, first: 'Mira', last: '', birth: NOW - 90 * 86400000, color: '#fff' },
        { id: 'localTheo', serverId: 22, first: 'Theo', last: '', birth: NOW - 90 * 86400000, color: '#fff' },
      ],
      selectedChildId: 'localTheo',
      timers: [{ id: 'tm', childId: 'localMira', activity: 'sleep', name: 'Sleep', start: NOW - 20 * M, saveAs: 'sleep' }],
      entries: [],
    });

    s().openTimerEdit('tm');
    s().setTimerLasted(20);
    s().save();

    expect(s().timers).toHaveLength(0);
    expect(s().entries[0].childId).toBe('localMira');
    await flush();
    // `commitWrite` resolves the child server id from the ENTRY, so a wrong
    // owner creates the record under the wrong child, which no local fix undoes.
    expect(h.pushedChildServerIds).toEqual([11]);
  });

  it('"Still running" after a length keeps the timer live on save', () => {
    useAppStore.setState({ timers: [feedingTimer('t9c')] });
    s().openTimerEdit('t9c');
    s().setTimerLasted(30);
    s().setOngoing();
    expect(s().te.ongoing).toBe(true);
    s().save();
    expect(s().timers).toHaveLength(1);
    expect(s().entries).toHaveLength(0);
    expect(s().timers[0].start).toBe(NOW - 12 * M);
  });

  it('persists tags edited on a running timer and folds them into the stopped entry', () => {
    useAppStore.setState({ timers: [feedingTimer('t8')] });
    s().openTimerEdit('t8');
    s().toggleTag('Cluster');
    s().saveTimerDetails();
    expect(s().timers[0].tags).toEqual(['Cluster']);
    s().openTimerEdit('t8');
    expect(s().te.tags).toEqual(['Cluster']);
    s().stopTimer('t8');
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.tags).toContain('Cluster');
  });
});

describe('saved servers', () => {
  it('connect adds the connected server to the retry list', async () => {
    useAppStore.setState({ savedServers: [], connected: false });
    await s().connect('https://a.lan', 'tok');
    expect(s().savedServers.map((x) => x.serverUrl)).toContain('https://a.lan');
    expect(h.servers).toHaveLength(1);
  });

  it('forgetServer removes a server, persists, and toasts', () => {
    useAppStore.setState({
      savedServers: [
        { serverUrl: 'https://a.lan', token: 't', lastUsedAt: 1 },
        { serverUrl: 'https://b.lan', token: 't', lastUsedAt: 2 },
      ],
    });
    s().forgetServer('https://a.lan');
    expect(s().savedServers.map((x) => x.serverUrl)).toEqual(['https://b.lan']);
    expect(h.servers).toEqual([{ serverUrl: 'https://b.lan', token: 't', lastUsedAt: 2 }]);
    expect(s().toast).toBe('Removed');
  });

  it('hydrate loads saved servers and migrates the active connection', async () => {
    h.servers = [];
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    await s().hydrate();
    expect(s().savedServers.map((x) => x.serverUrl)).toContain('http://x');
    expect(h.servers.map((x: any) => x.serverUrl)).toContain('http://x');
  });

  it('a failed connect does not save the server', async () => {
    useAppStore.setState({ savedServers: [], connected: false });
    h.servers = [];
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('net'));
    await s().connect('https://bad.lan', 'tok');
    expect(s().connectError).toBeTruthy();
    expect(s().savedServers).toEqual([]);
    expect(h.servers).toEqual([]);
  });
});

describe('insights slice', () => {
  it('loadInsights in demo mode fills insightsEntries from local entries scoped to the child', async () => {
    useAppStore.setState({
      connection: { mode: 'local' } as any,
      selectedChildId: 'c1',
      entries: [
        { id: 's1', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any,
        { id: 's2', type: 'sleep', childId: 'c2', start: 3, end: 4, nap: false, tags: [] } as any,
      ],
      insightsLoaded: false, insightsLoading: false, insightsEntries: [], insightsError: false,
    });
    await useAppStore.getState().loadInsights();
    const s = useAppStore.getState();
    expect(s.insightsLoaded).toBe(true);
    expect(s.insightsEntries.map((e) => e.id)).toEqual(['s1']);
  });

  it('selectChild resets the insights cache', () => {
    useAppStore.setState({ insightsLoaded: true, insightsEntries: [{ id: 'x' } as any], insightsError: true });
    useAppStore.getState().selectChild('c2');
    expect(useAppStore.getState().insightsLoaded).toBe(false);
    expect(useAppStore.getState().insightsEntries).toEqual([]);
    expect(useAppStore.getState().insightsError).toBe(false);
  });

  it('loadInsights in non-demo mode fetches deep history from the server, keyed by the child\'s SERVER id', async () => {
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [SYNCED_C1], // serverId 501
      insightsLoaded: false, insightsLoading: false, insightsEntries: [], insightsError: false,
    });
    vi.mocked(loadInsightsHistory).mockResolvedValueOnce([
      { id: 'r1', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any,
    ]);
    await useAppStore.getState().loadInsights();
    expect(loadInsightsHistory).toHaveBeenCalledWith(
      { mode: 'server', serverUrl: 'x', token: 'y' },
      '501', // the SERVER id, not the local id 'c1'
      expect.any(Number),
    );
    const s = useAppStore.getState();
    expect(s.insightsEntries.map((e) => e.id)).toEqual(['r1']);
    expect(s.insightsLoaded).toBe(true);
  });

  // Regression: a Budkin-local id ('child' + Date.now()) must never reach the
  // server. `/api/sleep/?child=...` and its siblings need the numeric server id.
  it('loadInsights requests the SERVER id, not Budkin\'s local id, for a locally-created (already-synced) child', async () => {
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'child1752999999999',
      children: [{ id: 'child1752999999999', serverId: 9, first: 'Ada', last: '', birth: NOW, color: '#fff' }],
      insightsLoaded: false, insightsLoading: false, insightsEntries: [], insightsError: false,
    });
    vi.mocked(loadInsightsHistory).mockResolvedValueOnce([]);
    await useAppStore.getState().loadInsights();
    expect(loadInsightsHistory).toHaveBeenCalledWith(
      { mode: 'server', serverUrl: 'x', token: 'y' },
      '9',
      expect.any(Number),
    );
  });

  // A child that has never been pushed has no server id at all. This used to
  // hit the API with the local id, which `pageAll`'s per-page `.catch(() => [])`
  // swallowed, leaving Insights permanently empty with no error surfaced.
  // Skipping the fetch is the correct outcome here, not an error.
  it('loadInsights skips the fetch (no error) for a child that has never been pushed to the server', async () => {
    vi.mocked(loadInsightsHistory).mockClear();
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: NOW, color: '#fff' }], // no serverId
      insightsLoaded: false, insightsLoading: false, insightsEntries: [], insightsError: false,
    });
    await useAppStore.getState().loadInsights();
    expect(loadInsightsHistory).not.toHaveBeenCalled();
    const s = useAppStore.getState();
    expect(s.insightsEntries).toEqual([]);
    expect(s.insightsLoaded).toBe(true);
    expect(s.insightsError).toBe(false);
  });

  it('discards an in-flight fetch when the child switches mid-load and reloads for the new child', async () => {
    vi.mocked(loadInsightsHistory).mockClear();
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [
        { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW, color: '#fff' },
        { id: 'c2', serverId: 502, first: 'Rio', last: '', birth: NOW, color: '#eee' },
      ],
      insightsLoaded: false, insightsLoading: false, insightsEntries: [], insightsError: false,
    });
    // A deferred first call, so the child can switch while the fetch is in flight.
    let resolveC1!: (v: Entry[]) => void;
    vi.mocked(loadInsightsHistory).mockImplementationOnce(
      () => new Promise<Entry[]>((r) => { resolveC1 = r; }),
    );
    const inFlight = useAppStore.getState().loadInsights(); // c1 fetch starts
    // selectChild also refetches the child's records, so that fetch needs a
    // server view matching this fixture. The shared default mock reports an
    // EMPTY server, which reconcileChildren correctly reads as "both children
    // deleted server-side" and drops them.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [
        { id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW },
        { id: '502', serverId: 502, first: 'Rio', last: '', birth: NOW },
      ],
      entries: [],
      timers: [],
      selectedChildId: '502',
      lastFeed: {},
      measurements: [],
    });
    useAppStore.getState().selectChild('c2'); // switch lands mid-flight
    resolveC1([{ id: 'a1', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any]);
    await inFlight;
    await flush(); // let the re-triggered c2 load settle (default mock resolves [])

    const st = useAppStore.getState();
    expect(st.insightsEntries.map((e) => e.id)).not.toContain('a1');
    expect(loadInsightsHistory).toHaveBeenCalledTimes(2);
    expect(vi.mocked(loadInsightsHistory).mock.calls[1][1]).toBe('502');
    expect(st.insightsEntries).toEqual([]); // c2's (empty) result
    expect(st.insightsLoaded).toBe(true);
    expect(st.insightsLoading).toBe(false);
  });

  it('loadInsights surfaces an error and recovers on retry', async () => {
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [SYNCED_C1],
      insightsLoaded: false, insightsLoading: false, insightsEntries: [], insightsError: false,
    });
    vi.mocked(loadInsightsHistory).mockRejectedValueOnce(new Error('network'));
    await useAppStore.getState().loadInsights();
    expect(useAppStore.getState().insightsError).toBe(true);
    expect(useAppStore.getState().insightsLoading).toBe(false);
    expect(useAppStore.getState().insightsLoaded).toBe(false);

    // The error view resets insightsLoading before calling loadInsights again,
    // so mirror that here.
    vi.mocked(loadInsightsHistory).mockResolvedValueOnce([
      { id: 'r2', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any,
    ]);
    useAppStore.setState({ insightsLoading: false });
    await useAppStore.getState().loadInsights();
    expect(useAppStore.getState().insightsLoaded).toBe(true);
    expect(useAppStore.getState().insightsError).toBe(false);
  });

  it('reloadInsights re-fetches from the server even when already loaded, and swaps in the result', async () => {
    vi.mocked(loadInsightsHistory).mockClear();
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [SYNCED_C1],
      insightsLoaded: true, insightsLoading: false,
      insightsEntries: [{ id: 'old', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any],
      insightsError: false,
    });
    vi.mocked(loadInsightsHistory).mockResolvedValueOnce([
      { id: 'fresh', type: 'sleep', childId: 'c1', start: 3, end: 4, nap: false, tags: [] } as any,
    ]);
    await useAppStore.getState().reloadInsights();
    expect(loadInsightsHistory).toHaveBeenCalledTimes(1);
    const s = useAppStore.getState();
    expect(s.insightsEntries.map((e) => e.id)).toEqual(['fresh']);
    expect(s.insightsLoaded).toBe(true);
    expect(s.insightsLoading).toBe(false);
  });

  it('reloadInsights keeps existing entries and does not set insightsError when the fetch fails', async () => {
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [SYNCED_C1],
      insightsLoaded: true, insightsLoading: false,
      insightsEntries: [{ id: 'keep', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any],
      insightsError: false,
    });
    vi.mocked(loadInsightsHistory).mockRejectedValueOnce(new Error('network'));
    await useAppStore.getState().reloadInsights();
    const s = useAppStore.getState();
    expect(s.insightsEntries.map((e) => e.id)).toEqual(['keep']);
    expect(s.insightsError).toBe(false); // a good screen is not replaced by the error state
    expect(s.insightsLoading).toBe(false);
    expect(s.insightsLoaded).toBe(true);
  });

  it('reloadInsights discards its result when the child switches mid-flight', async () => {
    vi.mocked(loadInsightsHistory).mockClear();
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [
        { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW, color: '#fff' },
        { id: 'c2', serverId: 502, first: 'Rio', last: '', birth: NOW, color: '#eee' },
      ],
      insightsLoaded: true, insightsLoading: false,
      insightsEntries: [{ id: 'c2keep', type: 'sleep', childId: 'c2', start: 1, end: 2, nap: false, tags: [] } as any],
      insightsError: false,
    });
    let resolveC1!: (v: Entry[]) => void;
    vi.mocked(loadInsightsHistory).mockImplementationOnce(
      () => new Promise<Entry[]>((r) => { resolveC1 = r; }),
    );
    const inFlight = useAppStore.getState().reloadInsights(); // c1 fetch starts
    useAppStore.setState({ selectedChildId: 'c2' }); // switch lands mid-flight
    resolveC1([{ id: 'c1stale', type: 'sleep', childId: 'c1', start: 9, end: 10, nap: false, tags: [] } as any]);
    await inFlight;
    const st = useAppStore.getState();
    expect(st.insightsEntries.map((e) => e.id)).toEqual(['c2keep']);
    expect(st.insightsLoading).toBe(false);
  });

  it('reloadInsights in demo mode re-scopes insightsEntries from local entries', async () => {
    useAppStore.setState({
      connection: { mode: 'local' } as any,
      selectedChildId: 'c1',
      entries: [
        { id: 'l1', type: 'sleep', childId: 'c1', start: 1, end: 2, nap: false, tags: [] } as any,
        { id: 'l2', type: 'sleep', childId: 'c2', start: 3, end: 4, nap: false, tags: [] } as any,
      ],
      insightsLoaded: true, insightsLoading: false,
      insightsEntries: [], insightsError: false,
    });
    await useAppStore.getState().reloadInsights();
    const s = useAppStore.getState();
    expect(s.insightsEntries.map((e) => e.id)).toEqual(['l1']);
    expect(s.insightsLoaded).toBe(true);
  });

  it('reloadInsights no-ops while an initial load is already in flight', async () => {
    vi.mocked(loadInsightsHistory).mockClear();
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'x', token: 'y' } as any,
      selectedChildId: 'c1',
      children: [SYNCED_C1],
      insightsLoaded: false, insightsLoading: true, // a load is running
      insightsEntries: [], insightsError: false,
    });
    await useAppStore.getState().reloadInsights();
    expect(loadInsightsHistory).not.toHaveBeenCalled();
  });
});

describe('theme persistence', () => {
  it('toggleTheme persists the new mode via savePrefs', () => {
    useAppStore.setState({ themeMode: 'dark' });
    s().toggleTheme();
    expect(s().themeMode).toBe('light');
    expect(savePrefs).toHaveBeenCalledWith({ themeMode: 'light' });
  });

  it('toggling back to dark persists dark too', () => {
    useAppStore.setState({ themeMode: 'light' });
    s().toggleTheme();
    expect(s().themeMode).toBe('dark');
    expect(savePrefs).toHaveBeenCalledWith({ themeMode: 'dark' });
  });

  it('hydrate applies a persisted themeMode', async () => {
    h.prefs = { themeMode: 'light' };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ themeMode: 'dark' });
    await s().hydrate();
    expect(s().themeMode).toBe('light');
  });

  it('hydrate leaves themeMode alone when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ themeMode: 'dark' });
    await s().hydrate();
    expect(s().themeMode).toBe('dark');
  });

  it('hydrate applies a persisted theme for a demo connection too', async () => {
    h.prefs = { themeMode: 'light' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    useAppStore.setState({ themeMode: 'dark' });
    await s().hydrate();
    expect(s().themeMode).toBe('light');
  });
});

describe('unit-system persistence', () => {
  it('setUnitSystem updates state and persists via savePrefs', () => {
    useAppStore.setState({ unitSystem: 'metric' });
    s().setUnitSystem('imperial');
    expect(s().unitSystem).toBe('imperial');
    expect(savePrefs).toHaveBeenCalledWith({ unitSystem: 'imperial', unitsLabelOnlyAck: true });
  });

  it('toggleUnitSystem flips metric <-> imperial and persists each direction', () => {
    useAppStore.setState({ unitSystem: 'metric' });
    s().toggleUnitSystem();
    expect(s().unitSystem).toBe('imperial');
    expect(savePrefs).toHaveBeenCalledWith({ unitSystem: 'imperial', unitsLabelOnlyAck: true });
    s().toggleUnitSystem();
    expect(s().unitSystem).toBe('metric');
    expect(savePrefs).toHaveBeenCalledWith({ unitSystem: 'metric', unitsLabelOnlyAck: true });
  });

  it('hydrate applies a persisted unitSystem', async () => {
    h.prefs = { unitSystem: 'imperial' };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ unitSystem: 'metric' });
    await s().hydrate();
    expect(s().unitSystem).toBe('imperial');
  });

  it('hydrate leaves unitSystem at its default when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ unitSystem: 'metric' });
    await s().hydrate();
    expect(s().unitSystem).toBe('metric');
  });
});

// TEMPORARY: goes with src/features/unitsNotice.
describe('label-only units notice', () => {
  beforeEach(() => useUnitsNotice.setState({ visible: false }));
  afterEach(() => useAppStore.setState({ unitSystem: 'metric' }));

  const hydrateWith = async (prefs: Record<string, unknown>) => {
    h.prefs = prefs;
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
  };

  it('shows once for a user who had imperial selected before the update', async () => {
    await hydrateWith({ unitSystem: 'imperial' });
    expect(useUnitsNotice.getState().visible).toBe(true);
  });

  it('stays hidden once acknowledged', async () => {
    await hydrateWith({ unitSystem: 'imperial', unitsLabelOnlyAck: true });
    expect(useUnitsNotice.getState().visible).toBe(false);
  });

  it('never shows for metric or a fresh install', async () => {
    await hydrateWith({ unitSystem: 'metric' });
    expect(useUnitsNotice.getState().visible).toBe(false);
    await hydrateWith({});
    expect(useUnitsNotice.getState().visible).toBe(false);
  });

  it('choosing units in Settings hides it and records the ack', async () => {
    await hydrateWith({ unitSystem: 'imperial' });
    s().setUnitSystem('imperial');
    expect(useUnitsNotice.getState().visible).toBe(false);
    expect(savePrefs).toHaveBeenCalledWith({ unitSystem: 'imperial', unitsLabelOnlyAck: true });
  });
});

describe('reminder preference persistence', () => {
  it('setReminderPref updates state and persists via savePrefs for a plain toggle', () => {
    useAppStore.setState({ dueDateReminders: true });
    s().setReminderPref('dueDateReminders', false);
    expect(s().dueDateReminders).toBe(false);
    expect(savePrefs).toHaveBeenCalledWith({ dueDateReminders: false });
  });

  it('setReminderPref updates staleTimerReminders and persists', () => {
    useAppStore.setState({ staleTimerReminders: true });
    s().setReminderPref('staleTimerReminders', false);
    expect(s().staleTimerReminders).toBe(false);
    expect(savePrefs).toHaveBeenCalledWith({ staleTimerReminders: false });
  });

  it('setReminderPref updates ageMilestones and persists', () => {
    useAppStore.setState({ ageMilestones: true });
    s().setReminderPref('ageMilestones', false);
    expect(s().ageMilestones).toBe(false);
    expect(savePrefs).toHaveBeenCalledWith({ ageMilestones: false });
  });

  it('switching pumpingReminders ON stamps pumpingEnabledAt with the current time', () => {
    useAppStore.setState({ pumpingReminders: false, pumpingEnabledAt: null });
    const before = Date.now();
    s().setReminderPref('pumpingReminders', true);
    const after = Date.now();
    expect(s().pumpingReminders).toBe(true);
    expect(s().pumpingEnabledAt).not.toBeNull();
    expect(s().pumpingEnabledAt as number).toBeGreaterThanOrEqual(before);
    expect(s().pumpingEnabledAt as number).toBeLessThanOrEqual(after);
    expect(savePrefs).toHaveBeenCalledWith({ pumpingReminders: true, pumpingEnabledAt: s().pumpingEnabledAt });
  });

  it('switching pumpingReminders OFF clears pumpingEnabledAt to null', () => {
    useAppStore.setState({ pumpingReminders: true, pumpingEnabledAt: NOW });
    s().setReminderPref('pumpingReminders', false);
    expect(s().pumpingReminders).toBe(false);
    expect(s().pumpingEnabledAt).toBeNull();
    expect(savePrefs).toHaveBeenCalledWith({ pumpingReminders: false, pumpingEnabledAt: null });
  });

  it('setPumpingInterval updates state and persists via savePrefs', () => {
    useAppStore.setState({ pumpingIntervalMin: 180 });
    s().setPumpingInterval(240);
    expect(s().pumpingIntervalMin).toBe(240);
    expect(savePrefs).toHaveBeenCalledWith({ pumpingIntervalMin: 240 });
  });

  it('hydrate applies persisted reminder prefs', async () => {
    h.prefs = {
      dueDateReminders: false,
      staleTimerReminders: false,
      ageMilestones: false,
      pumpingReminders: true,
      pumpingIntervalMin: 120,
      pumpingEnabledAt: NOW,
    };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({
      dueDateReminders: true,
      staleTimerReminders: true,
      ageMilestones: true,
      pumpingReminders: false,
      pumpingIntervalMin: 180,
      pumpingEnabledAt: null,
    });
    await s().hydrate();
    expect(s().dueDateReminders).toBe(false);
    expect(s().staleTimerReminders).toBe(false);
    expect(s().ageMilestones).toBe(false);
    expect(s().pumpingReminders).toBe(true);
    expect(s().pumpingIntervalMin).toBe(120);
    expect(s().pumpingEnabledAt).toBe(NOW);
  });

  it('hydrate leaves reminder prefs at their defaults when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({
      dueDateReminders: true,
      staleTimerReminders: true,
      ageMilestones: true,
      pumpingReminders: false,
      pumpingIntervalMin: 180,
      pumpingEnabledAt: null,
    });
    await s().hydrate();
    expect(s().dueDateReminders).toBe(true);
    expect(s().staleTimerReminders).toBe(true);
    expect(s().ageMilestones).toBe(true);
    expect(s().pumpingReminders).toBe(false);
    expect(s().pumpingIntervalMin).toBe(180);
    expect(s().pumpingEnabledAt).toBeNull();
  });

  // A persisted `false` must survive hydration: a truthiness check reads it as
  // "nothing persisted" and silently resurrects the default `true`.
  it('hydrate restores a persisted false, not the default true (truthiness regression guard)', async () => {
    h.prefs = { dueDateReminders: false };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ dueDateReminders: true });
    await s().hydrate();
    expect(s().dueDateReminders).toBe(false);
  });

  // pumpingEnabledAt's guard is `!== undefined`, not `!= null`: a persisted
  // explicit `null` must overwrite a stale non-null value already in memory.
  it('hydrate restores a persisted null pumpingEnabledAt over a stale in-memory value', async () => {
    h.prefs = { pumpingEnabledAt: null };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ pumpingEnabledAt: NOW });
    await s().hydrate();
    expect(s().pumpingEnabledAt).toBeNull();
  });

  it('napSuggestions defaults to off, because it is advice rather than a fact', () => {
    expect(s().napSuggestions).toBe(false);
  });

  it('setReminderPref updates napSuggestions and persists', () => {
    useAppStore.setState({ napSuggestions: false });
    s().setReminderPref('napSuggestions', true);
    expect(s().napSuggestions).toBe(true);
    expect(savePrefs).toHaveBeenCalledWith({ napSuggestions: true });
  });

  it('hydrate applies a persisted napSuggestions, including a stored false', async () => {
    h.prefs = { napSuggestions: true };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ napSuggestions: false });
    await s().hydrate();
    expect(s().napSuggestions).toBe(true);

    // `!= null`, not truthiness: a persisted false has to survive hydration.
    h.prefs = { napSuggestions: false };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ napSuggestions: true });
    await s().hydrate();
    expect(s().napSuggestions).toBe(false);
  });

  it('treatmentReminders defaults on', () => {
    expect(useAppStore.getState().treatmentReminders).toBe(true);
  });

  it('switching treatmentReminders ON stamps treatmentRemindersEnabledAt with the current time', () => {
    useAppStore.setState({ treatmentReminders: false, treatmentRemindersEnabledAt: null });
    const before = Date.now();
    s().setReminderPref('treatmentReminders', true);
    const after = Date.now();
    expect(s().treatmentReminders).toBe(true);
    expect(s().treatmentRemindersEnabledAt).not.toBeNull();
    expect(s().treatmentRemindersEnabledAt as number).toBeGreaterThanOrEqual(before);
    expect(s().treatmentRemindersEnabledAt as number).toBeLessThanOrEqual(after);
    expect(savePrefs).toHaveBeenCalledWith({
      treatmentReminders: true,
      treatmentRemindersEnabledAt: s().treatmentRemindersEnabledAt,
    });
  });

  it('switching treatmentReminders OFF clears treatmentRemindersEnabledAt to null', () => {
    useAppStore.setState({ treatmentReminders: true, treatmentRemindersEnabledAt: NOW });
    s().setReminderPref('treatmentReminders', false);
    expect(s().treatmentReminders).toBe(false);
    expect(s().treatmentRemindersEnabledAt).toBeNull();
    expect(savePrefs).toHaveBeenCalledWith({
      treatmentReminders: false,
      treatmentRemindersEnabledAt: null,
    });
  });

  it('hydrate applies persisted treatment reminder prefs', async () => {
    h.prefs = { treatmentReminders: false, treatmentRemindersEnabledAt: 1234 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ treatmentReminders: true, treatmentRemindersEnabledAt: null });
    await s().hydrate();
    expect(s().treatmentReminders).toBe(false);
    expect(s().treatmentRemindersEnabledAt).toBe(1234);
  });

  // Same `!== undefined` guard as pumpingEnabledAt: a persisted explicit `null`
  // must overwrite a stale non-null value already in memory.
  it('hydrate restores a persisted null treatmentRemindersEnabledAt over a stale in-memory value', async () => {
    h.prefs = { treatmentRemindersEnabledAt: null };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ treatmentRemindersEnabledAt: NOW });
    await s().hydrate();
    expect(s().treatmentRemindersEnabledAt).toBeNull();
  });
});

describe('growth-reference persistence', () => {
  it('setGrowthReference toggles the flag and persists it', () => {
    useAppStore.setState({ showGrowthReference: true });
    s().setGrowthReference(false);
    expect(s().showGrowthReference).toBe(false);
    expect(savePrefs).toHaveBeenCalledWith({ showGrowthReference: false });
  });

  it('hydrate restores a persisted false (the state worth remembering)', async () => {
    h.prefs = { showGrowthReference: false };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ showGrowthReference: true });
    await s().hydrate();
    expect(s().showGrowthReference).toBe(false);
  });
});

describe('rhythm-layer persistence', () => {
  it('setRhythmLayer toggles one layer and persists all three', () => {
    useAppStore.setState({ rhythmShowSleep: true, rhythmShowFeeds: true, rhythmShowDiapers: true });
    s().setRhythmLayer('diapers', false);
    expect(s().rhythmShowDiapers).toBe(false);
    expect(s().rhythmShowSleep).toBe(true);
    expect(s().rhythmShowFeeds).toBe(true);
    expect(savePrefs).toHaveBeenCalledWith({ rhythmShowSleep: true, rhythmShowFeeds: true, rhythmShowDiapers: false });
  });

  it('setRhythmLayer can turn a layer back on', () => {
    useAppStore.setState({ rhythmShowSleep: true, rhythmShowFeeds: false, rhythmShowDiapers: true });
    s().setRhythmLayer('feeds', true);
    expect(s().rhythmShowFeeds).toBe(true);
    expect(savePrefs).toHaveBeenCalledWith({ rhythmShowSleep: true, rhythmShowFeeds: true, rhythmShowDiapers: true });
  });

  it('hydrate restores a persisted false layer (the state worth remembering)', async () => {
    h.prefs = { rhythmShowDiapers: false };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ rhythmShowDiapers: true });
    await s().hydrate();
    expect(s().rhythmShowDiapers).toBe(false);
  });

  it('hydrate leaves layers on by default when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ rhythmShowSleep: true, rhythmShowFeeds: true, rhythmShowDiapers: true });
    await s().hydrate();
    expect(s().rhythmShowSleep).toBe(true);
    expect(s().rhythmShowFeeds).toBe(true);
    expect(s().rhythmShowDiapers).toBe(true);
  });
});

describe('home card visibility', () => {
  const ALL_BUT_SLEEP = ['feeding', 'diaper', 'pumping', 'tummy', 'bath', 'temperature', 'medication'] as const;

  it('setActivityVisible hides a tile and persists the hidden list', () => {
    s().setActivityVisible('pumping', false);
    expect(s().hiddenActivities).toEqual(['pumping']);
    expect(savePrefs).toHaveBeenCalledWith({ hiddenActivities: ['pumping'] });
  });

  it('keeps the hidden list in Home order, whatever order tiles were hidden in', () => {
    s().setActivityVisible('pumping', false);
    s().setActivityVisible('feeding', false);
    expect(s().hiddenActivities).toEqual(['feeding', 'pumping']);
  });

  it('setActivityVisible can show a tile again', () => {
    useAppStore.setState({ hiddenActivities: ['pumping', 'bath'] });
    s().setActivityVisible('pumping', true);
    expect(s().hiddenActivities).toEqual(['bath']);
    expect(savePrefs).toHaveBeenCalledWith({ hiddenActivities: ['bath'] });
  });

  it('refuses to hide the last visible tile', () => {
    useAppStore.setState({ hiddenActivities: [...ALL_BUT_SLEEP] });
    s().setActivityVisible('sleep', false);
    expect(s().hiddenActivities).toEqual([...ALL_BUT_SLEEP]);
    expect(savePrefs).not.toHaveBeenCalled();
  });

  it('hydrate restores a persisted list, dropping anything unknown', async () => {
    h.prefs = { hiddenActivities: ['pumping', 'note', 'bogus', 'pumping'] };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().hiddenActivities).toEqual(['pumping']);
  });

  it('hydrate shows every tile when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().hiddenActivities).toEqual([]);
  });

  it('a quick timer starts as the first save-as option still on Home', () => {
    useAppStore.setState({ connection: { mode: 'local' }, hiddenActivities: ['feeding'] });
    s().startQuickTimer();
    expect(s().timers[0].saveAs).toBe('sleep');
    expect(s().timers[0].name).toBe('Sleep');
  });

  it('a quick timer falls back to feeding when every save-as option is hidden', () => {
    useAppStore.setState({ connection: { mode: 'local' }, hiddenActivities: ['feeding', 'sleep', 'pumping', 'tummy'] });
    s().startQuickTimer();
    expect(s().timers[0].saveAs).toBe('feeding');
  });
});

describe('bath rhythm persistence', () => {
  it('seeds a child rhythm from the legacy pref, plus one day', async () => {
    h.prefs = { smallWashesPerBig: 5 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await useAppStore.getState().hydrate();
    expect(useAppStore.getState().legacyRhythm).toEqual({ fullEveryDays: 6, quickEveryDays: 1 });
    expect(useAppStore.getState().bathRhythms).toEqual({});
  });

  it('falls back to the built-in default with no legacy pref stored', async () => {
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await useAppStore.getState().hydrate();
    expect(useAppStore.getState().legacyRhythm).toEqual({ fullEveryDays: 3, quickEveryDays: 1 });
  });

  it('writes one child rhythm without disturbing another', async () => {
    useAppStore.setState({ bathRhythms: { c2: { fullEveryDays: 7, quickEveryDays: 2 } } });
    useAppStore.getState().setBathRhythm('c1', { fullEveryDays: 1 });
    expect(useAppStore.getState().bathRhythms).toEqual({
      c1: { fullEveryDays: 1, quickEveryDays: 1 },
      c2: { fullEveryDays: 7, quickEveryDays: 2 },
    });
  });

  it('clamps on the way in, so persistence never holds an out-of-range value', () => {
    useAppStore.setState({ bathRhythms: {} });
    useAppStore.getState().setBathRhythm('c1', { fullEveryDays: 900, quickEveryDays: -3 });
    expect(useAppStore.getState().bathRhythms.c1).toEqual({ fullEveryDays: 30, quickEveryDays: 0 });
  });
});

describe('bath rhythm sync (a `bath:rhythm`-tagged note, one per child)', () => {
  it('writes the whole rhythm to the server when a half of it is edited', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 3, quickEveryDays: 1 } } });
    s().setBathRhythm('c1', { fullEveryDays: 5 });
    await flush();
    // The note carries both intervals, so the unedited half rides along.
    expect(h.bathRhythmWritten).toEqual([{ childServerId: 501, rhythm: { fullEveryDays: 5, quickEveryDays: 1 } }]);
  });

  it('writes nothing for a child that has never been pushed', async () => {
    s().setBathRhythm('c1', { fullEveryDays: 5 });
    await flush();
    expect(h.bathRhythmWritten).toHaveLength(0);
  });

  it('queues an offline edit instead of writing, then replays it on flush', async () => {
    useAppStore.setState({ children: [SYNCED_C1], offline: true });
    s().setBathRhythm('c1', { fullEveryDays: 4, quickEveryDays: 2 });
    await flush();
    expect(h.bathRhythmWritten).toHaveLength(0);
    expect(h.pendingOps).toContainEqual({
      op: 'update',
      entity: 'bathRhythm',
      childId: 'c1',
      rhythm: { fullEveryDays: 4, quickEveryDays: 2 },
    });

    useAppStore.setState({ offline: false });
    await s().flushPendingOps();
    expect(h.bathRhythmWritten).toEqual([{ childServerId: 501, rhythm: { fullEveryDays: 4, quickEveryDays: 2 } }]);
    expect(h.pendingOps).toHaveLength(0);
  });

  // Local id at enqueue time, server id resolved at replay time: the child may have been
  // pushed in between, and a frozen server id would have been null for it.
  it('replays a rhythm queued before its child was ever pushed', async () => {
    h.pendingOps = [
      { op: 'update', entity: 'bathRhythm', childId: 'c1', rhythm: { fullEveryDays: 6, quickEveryDays: 1 } },
    ];
    useAppStore.setState({ children: [SYNCED_C1] });
    await s().flushPendingOps();
    expect(h.bathRhythmWritten).toEqual([{ childServerId: 501, rhythm: { fullEveryDays: 6, quickEveryDays: 1 } }]);
  });

  it('keeps the op queued while its child is still unsynced', async () => {
    h.pendingOps = [
      { op: 'update', entity: 'bathRhythm', childId: 'c1', rhythm: { fullEveryDays: 6, quickEveryDays: 1 } },
    ];
    await s().flushPendingOps();
    expect(h.bathRhythmWritten).toHaveLength(0);
    expect(h.pendingOps).toHaveLength(1);
  });

  it('queues a failed online write so the change is retried rather than lost', async () => {
    h.bathRhythmWriteFails = true;
    useAppStore.setState({ children: [SYNCED_C1] });
    s().setBathRhythm('c1', { fullEveryDays: 5, quickEveryDays: 1 });
    await flush();
    expect(s().bathRhythms.c1).toEqual({ fullEveryDays: 5, quickEveryDays: 1 });
    expect(h.pendingOps).toContainEqual({
      op: 'update',
      entity: 'bathRhythm',
      childId: 'c1',
      rhythm: { fullEveryDays: 5, quickEveryDays: 1 },
    });
  });

  // The wire keys rhythms by SERVER child id (a server child's `id` is `String(serverId)`),
  // so the merge has to translate them into the local id space the map is keyed by.
  const serverLoad = (bathRhythms: unknown) =>
    ({
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: NOW - 90 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      treatments: [],
      bathRhythms,
    }) as any;

  it('applies the server rhythm over the local one, keyed by LOCAL child id', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 3, quickEveryDays: 1 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({ '501': { fullEveryDays: 7, quickEveryDays: 2 } }));
    await s().refresh();
    expect(s().bathRhythms.c1).toEqual({ fullEveryDays: 7, quickEveryDays: 2 });
    // Under the local id, never the server one.
    expect(s().bathRhythms['501']).toBeUndefined();
  });

  it('leaves a child the server holds no rhythm note for on its local value', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 9, quickEveryDays: 1 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({}));
    await s().refresh();
    expect(s().bathRhythms.c1).toEqual({ fullEveryDays: 9, quickEveryDays: 1 });
  });

  // Distinct from {}: an empty answer says nobody has a rhythm recorded, a failed fetch
  // says nothing at all, and reading the second as the first would let a timeout seed
  // the server with this device's stale value.
  it('leaves every local rhythm alone when the rhythm fetch failed', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 9, quickEveryDays: 1 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad(null));
    await s().refresh();
    await flush();
    expect(s().bathRhythms.c1).toEqual({ fullEveryDays: 9, quickEveryDays: 1 });
    expect(h.bathRhythmWritten).toHaveLength(0);
  });

  // A half the server carries wins; a half it does not is filled from the value this
  // device already had, so a note written by a build that knows only one of them cannot
  // silently reset the other to the default.
  it('takes only the halves the server actually carries', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 9, quickEveryDays: 2 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({ '501': { fullEveryDays: 4 } }));
    await s().refresh();
    expect(s().bathRhythms.c1).toEqual({ fullEveryDays: 4, quickEveryDays: 2 });
  });

  it('clamps an out-of-range interval arriving from the server', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: {} });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({ '501': { fullEveryDays: 900, quickEveryDays: -3 } }));
    await s().refresh();
    expect(s().bathRhythms.c1).toEqual({ fullEveryDays: 30, quickEveryDays: 0 });
  });

  it('persists the merged map, so the server rhythm survives going offline', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: {} });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({ '501': { fullEveryDays: 7, quickEveryDays: 2 } }));
    await s().refresh();
    await flush();
    expect(h.bathRhythms).toEqual({ c1: { fullEveryDays: 7, quickEveryDays: 2 } });
  });

  // Existing installs set their rhythm before it synced at all, so the first load after
  // upgrading has to seed the server from what the device already holds.
  it('uploads a local rhythm the server has no note for', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 9, quickEveryDays: 1 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({}));
    await s().refresh();
    await flush();
    expect(h.bathRhythmWritten).toEqual([{ childServerId: 501, rhythm: { fullEveryDays: 9, quickEveryDays: 1 } }]);
  });

  it('uploads nothing for a child still on the untouched default', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: {} });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({}));
    await s().refresh();
    await flush();
    expect(h.bathRhythmWritten).toHaveLength(0);
  });

  it('does not re-upload a rhythm the server already has a note for', async () => {
    useAppStore.setState({ children: [SYNCED_C1], bathRhythms: { c1: { fullEveryDays: 7, quickEveryDays: 2 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({ '501': { fullEveryDays: 7, quickEveryDays: 2 } }));
    await s().refresh();
    await flush();
    expect(h.bathRhythmWritten).toHaveLength(0);
  });

  it('uploads nothing for a child that is not on the server yet', async () => {
    // The default `c1` has no serverId, so the note has nothing to reference.
    useAppStore.setState({ bathRhythms: { c1: { fullEveryDays: 9, quickEveryDays: 1 } } });
    vi.mocked(loadFromServer).mockResolvedValueOnce(serverLoad({}));
    await s().refresh();
    await flush();
    expect(h.bathRhythmWritten).toHaveLength(0);
  });
});

describe('loadProfile (lazy fetch of read-only Baby Buddy server settings)', () => {
  it('demo mode: profile stays null, marked loaded, no fetch', async () => {
    useAppStore.setState({ connection: { mode: 'local' } });
    await s().loadProfile();
    expect(s().profile).toBeNull();
    expect(s().profileLoaded).toBe(true);
    expect(s().profileLoading).toBe(false);
    expect(loadProfileFromServer).not.toHaveBeenCalled();
  });

  it('success: fetches and stores the profile', async () => {
    h.profile = { username: 'alex', timezone: 'UTC', language: 'en' } as Profile;
    await s().loadProfile();
    expect(s().profile).toEqual(h.profile);
    expect(s().profileLoaded).toBe(true);
    expect(s().profileLoading).toBe(false);
    expect(s().profileError).toBe(false);
    expect(loadProfileFromServer).toHaveBeenCalledWith(s().connection);
  });

  it('error: sets profileError and clears loading, logs the status, without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.profileFails = true;
    await expect(s().loadProfile()).resolves.toBeUndefined();
    expect(s().profileError).toBe(true);
    expect(s().profileLoading).toBe(false);
    expect(s().profileLoaded).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('laziness: a second call no-ops once loaded', async () => {
    await s().loadProfile();
    expect(vi.mocked(loadProfileFromServer)).toHaveBeenCalledTimes(1);
    await s().loadProfile();
    expect(vi.mocked(loadProfileFromServer)).toHaveBeenCalledTimes(1);
  });

  it('laziness: a second call no-ops while already loading', async () => {
    let resolve!: (v: Profile | null) => void;
    vi.mocked(loadProfileFromServer).mockImplementationOnce(
      () => new Promise<Profile | null>((r) => { resolve = r; }),
    );
    const first = s().loadProfile();
    const second = s().loadProfile();
    resolve({ username: 'alex' });
    await Promise.all([first, second]);
    expect(vi.mocked(loadProfileFromServer)).toHaveBeenCalledTimes(1);
  });

  it('drops a stale result if the session changed while /api/profile/ was in flight', async () => {
    let resolve!: (v: Profile | null) => void;
    vi.mocked(loadProfileFromServer).mockImplementationOnce(
      () => new Promise<Profile | null>((r) => { resolve = r; }),
    );
    const p = s().loadProfile();
    // session switches to a different server mid-fetch (as a reset would)
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'https://b', token: 'b' },
      profile: null,
      profileLoaded: false,
    });
    resolve({ username: 'server-a-user' });
    await p;
    expect(s().profile).toBeNull();
    expect(s().profileLoaded).toBe(false);
  });

  it('no connection: no-ops without fetching', async () => {
    useAppStore.setState({ connection: null });
    await s().loadProfile();
    expect(s().profileLoaded).toBe(false);
    expect(loadProfileFromServer).not.toHaveBeenCalled();
  });

  it('disconnect clears the profile state', async () => {
    await s().loadProfile();
    expect(s().profileLoaded).toBe(true);
    s().disconnect();
    expect(s().profile).toBeNull();
    expect(s().profileLoaded).toBe(false);
    expect(s().profileError).toBe(false);
  });

  it('connect resets profile state so a newly-connected server refetches', async () => {
    await s().loadProfile();
    expect(s().profileLoaded).toBe(true);
    await s().connect('https://new.lan', 'tok2');
    expect(s().profileLoaded).toBe(false);
    expect(s().profile).toBeNull();
    expect(s().profileError).toBe(false);
  });
});

describe('loadTags (lazy, cached server tag list for the picker)', () => {
  it('success: fetches, stores the tag list, and marks loaded', async () => {
    h.tags = [{ name: 'Fussy', color: '#f80' }, { name: 'Sleepy' }];
    await s().loadTags();
    expect(s().tags).toEqual(h.tags);
    expect(s().tagsLoaded).toBe(true);
    expect(s().tagsLoading).toBe(false);
    expect(loadTagsFromServer).toHaveBeenCalledWith(s().connection);
  });

  it('laziness: a second call no-ops once loaded', async () => {
    await s().loadTags();
    expect(vi.mocked(loadTagsFromServer)).toHaveBeenCalledTimes(1);
    await s().loadTags();
    expect(vi.mocked(loadTagsFromServer)).toHaveBeenCalledTimes(1);
  });

  it('laziness: a second call no-ops while already loading', async () => {
    let resolve!: (v: Tag[]) => void;
    vi.mocked(loadTagsFromServer).mockImplementationOnce(
      () => new Promise<Tag[]>((r) => { resolve = r; }),
    );
    const first = s().loadTags();
    const second = s().loadTags();
    resolve([{ name: 'Fussy' }]);
    await Promise.all([first, second]);
    expect(vi.mocked(loadTagsFromServer)).toHaveBeenCalledTimes(1);
  });

  it('local mode: seeds the fallback tag list without hitting the server', async () => {
    useAppStore.setState({ connection: { mode: 'local' } });
    await s().loadTags();
    expect(s().tags).toEqual(DEMO_TAGS);
    expect(s().tags.map((t) => t.name)).toEqual(['Left side', 'Cluster', 'Spit-up', 'Fussy', 'Sleepy']);
    expect(s().tagsLoaded).toBe(true);
    expect(loadTagsFromServer).not.toHaveBeenCalled();
  });

  it('no connection: no-ops without fetching', async () => {
    useAppStore.setState({ connection: null });
    await s().loadTags();
    expect(s().tagsLoaded).toBe(false);
    expect(loadTagsFromServer).not.toHaveBeenCalled();
  });

  it('error: tolerates staleness — keeps existing tags, clears loading, stays unloaded for retry', async () => {
    useAppStore.setState({ tags: [{ name: 'Cached' }] });
    h.tagsFails = true;
    await expect(s().loadTags()).resolves.toBeUndefined();
    expect(s().tags).toEqual([{ name: 'Cached' }]);
    expect(s().tagsLoading).toBe(false);
    expect(s().tagsLoaded).toBe(false); // can retry on the next open
  });

  it('drops a stale result if the session changed while /api/tags/ was in flight', async () => {
    let resolve!: (v: Tag[]) => void;
    vi.mocked(loadTagsFromServer).mockImplementationOnce(
      () => new Promise<Tag[]>((r) => { resolve = r; }),
    );
    const p = s().loadTags();
    // session switches to a different server mid-fetch (as a reset would)
    useAppStore.setState({
      connection: { mode: 'server', serverUrl: 'https://b', token: 'b' },
      tags: [],
      tagsLoaded: false,
    });
    resolve([{ name: 'ServerA-only' }]);
    await p;
    expect(s().tags).toEqual([]);
    expect(s().tagsLoaded).toBe(false);
  });
});

describe('createTag (free-form tag creation)', () => {
  it('trims a new name and selects it onto the working entry', () => {
    s().openSheet('feeding');
    s().createTag('  Growth spurt  ');
    expect(s().te.tags).toContain('Growth spurt');
  });

  it('rejects a blank / whitespace-only name', () => {
    s().openSheet('feeding');
    s().createTag('   ');
    s().createTag('');
    expect(s().te.tags).toEqual([]);
  });

  it('rejects the structural HIDDEN_TAGS so they can never be created', () => {
    s().openSheet('feeding');
    for (const t of ['bath', 'small', 'big', 'left', 'right']) s().createTag(t);
    expect(s().te.tags).toEqual([]);
  });

  it('does not duplicate an already-selected tag', () => {
    s().openSheet('feeding');
    s().createTag('Fussy');
    s().createTag('Fussy');
    expect(s().te.tags.filter((t) => t === 'Fussy')).toHaveLength(1);
  });

  it('a created tag rides onto the saved entry.tags', () => {
    s().openSheet('feeding');
    s().createTag('Teething');
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.tags).toContain('Teething');
  });
});

describe('visibleTags (union of server + selected, minus structural)', () => {
  const server: Tag[] = [
    { name: 'Fussy', color: '#f80' },
    { name: 'Sleepy', color: '#08f' },
    { name: 'left' }, // a structural marker that leaked into the server list
  ];

  it('unions server tags with entry-only tags and drops HIDDEN_TAGS', () => {
    const out = visibleTags(server, ['Cluster', 'right']);
    expect(out.map((t) => t.name)).toEqual(['Fussy', 'Sleepy', 'Cluster']);
    expect(out.map((t) => t.name)).not.toContain('left');
    expect(out.map((t) => t.name)).not.toContain('right');
  });

  it('carries the server color through and leaves entry-only tags colorless', () => {
    const out = visibleTags(server, ['Cluster']);
    expect(out.find((t) => t.name === 'Fussy')?.color).toBe('#f80');
    expect(out.find((t) => t.name === 'Cluster')?.color).toBeUndefined();
  });

  it('does not duplicate a selected tag that is already a server tag', () => {
    const out = visibleTags(server, ['Fussy']);
    expect(out.filter((t) => t.name === 'Fussy')).toHaveLength(1);
  });

  it('a breastfeeding "both" entry folds left/right into tags, but they never show as chips', () => {
    s().openSheet('feeding');
    s().setTE({ feedType: 'breast', method: 'both', startSide: 'left' });
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'feeding' }>;
    expect(e.tags).toContain('left');
    const chips = visibleTags(server, e.tags).map((t) => t.name);
    expect(chips).not.toContain('left');
    expect(chips).not.toContain('right');
  });
});

describe('adopt (push a local-mode user\'s data up to a Baby Buddy server)', () => {
  beforeEach(() => {
    useAppStore.setState({ connection: { mode: 'local' }, connected: true });
    vi.mocked(serverHasData).mockClear();
    vi.mocked(uploadUnsynced).mockClear();
    vi.mocked(matchServerChild).mockClear();
    vi.mocked(loadFromServer).mockClear();
    vi.mocked(saveConnection).mockClear();
    vi.mocked(serverHasData).mockResolvedValue(false);
    vi.mocked(matchServerChild).mockReturnValue(null);
    // Full-success default for this block: every serverId==null record gets
    // stamped. Individual tests override it for the partial-upload and
    // server-switch scenarios.
    vi.mocked(uploadUnsynced).mockImplementation(async (state) => ({
      children: state.children.map((c) => (c.serverId == null ? { ...c, serverId: 501 } : c)),
      entries: state.entries.map((e) => (e.serverId == null ? { ...e, serverId: 601 } : e)),
      measurements: state.measurements.map((m) => (m.serverId == null ? { ...m, serverId: 701 } : m)),
    }));
  });

  it('against an empty server: uploads the local data and switches to server mode', async () => {
    const localChild: Child = { id: 'localA', first: 'Ann', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild] });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    expect(serverHasData).toHaveBeenCalledWith({ mode: 'server', serverUrl: 'https://new.lan', token: 'tok' });
    const uploaded = vi.mocked(uploadUnsynced).mock.calls[0][0];
    expect(uploaded.children).toEqual([localChild]);
    expect(s().connection).toEqual({ mode: 'server', serverUrl: 'https://new.lan', token: 'tok' });
    expect(s().connected).toBe(true);
    expect(loadFromServer).toHaveBeenCalledWith(
      { mode: 'server', serverUrl: 'https://new.lan', token: 'tok' },
      undefined,
      expect.any(Number),
    );
    expect(saveConnection).toHaveBeenCalledWith({ mode: 'server', serverUrl: 'https://new.lan', token: 'tok' });
    // The adopted entities now belong to this server: the origin is stamped
    // alongside the connection, licensing a later reconnect through connect()
    // to reconcile them.
    expect(h.entityOrigin).toBe('https://new.lan');
    // Full success clears the persisted adopt target, so a later adopt against
    // a different server has nothing stale to reset.
    expect(clearAdoptTarget).toHaveBeenCalled();
  });

  // The adopt sheet can be dismissed mid-flight (its scrim has no `busy` gate),
  // so adopt is still awaiting its post-upload GET while the user is back in a
  // fully interactive app. These two pin that a write landing in that gap
  // survives.
  it('keeps a child edit made DURING the post-upload reload', async () => {
    const localChild: Child = { id: 'localF', first: 'Fay', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild], selectedChildId: 'localF' });
    vi.mocked(loadFromServer).mockImplementationOnce(async () => {
      // The answer below was assembled before this rename, so believing it
      // wholesale would silently undo it.
      useAppStore.setState({
        children: [{ ...localChild, serverId: 501, first: 'Fayette' }],
      });
      return {
        treatments: [],
        children: [{ id: '501', serverId: 501, first: 'Fay', last: '', birth: NOW }],
        entries: [],
        timers: [],
        selectedChildId: '501',
        lastFeed: {},
        measurements: [],
      } as never;
    });

    await s().adopt('https://new.lan', 'tok');

    expect(s().children.map((c) => c.first)).toEqual(['Fayette']);
  });

  it('keeps a measurement created DURING the post-upload reload', async () => {
    const localChild: Child = { id: 'localG', first: 'Gus', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild], selectedChildId: 'localG', measurements: [] });
    vi.mocked(loadFromServer).mockImplementationOnce(async () => {
      // Saved and pushed in the gap, so it already carries a serverId and the
      // `serverId == null` rule alone would not rescue it.
      useAppStore.setState({
        measurements: [{ id: 'm-gap', serverId: 88, childId: 'localG', kind: 'weight', value: 6.4, date: NOW }],
      });
      return {
        treatments: [],
        children: [{ id: '501', serverId: 501, first: 'Gus', last: '', birth: NOW }],
        entries: [],
        timers: [],
        selectedChildId: '501',
        lastFeed: {},
        measurements: [],
      } as never;
    });

    await s().adopt('https://new.lan', 'tok');

    expect(s().measurements.map((m) => m.id)).toEqual(['m-gap']);
  });

  it('a local child\'s id survives a successful adopt, and selectedChildId still points at a real child', async () => {
    const localChild: Child = { id: 'localF', first: 'Fay', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild], selectedChildId: 'localF' });
    // The post-success reload: the server now knows this child (serverId 501,
    // the block's default stamp), returned under its own server-derived id.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Fay', last: '', birth: NOW }],
      entries: [], timers: [], selectedChildId: '501',
      lastFeed: {}, measurements: [],
    });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    // Reconciliation keeps the LOCAL id (entries/measurements reference it);
    // the server's numeric id is not substituted in.
    expect(s().children.map((c) => c.id)).toEqual(['localF']);
    expect(s().children[0].serverId).toBe(501);
    expect(s().selectedChildId).toBe('localF');
    expect(s().children.some((c) => c.id === s().selectedChildId)).toBe(true);
  });

  it('does not drop a child added while its post-upload reload is in flight', async () => {
    // adopt hand-rolls `applyServerLoad`'s merge and used to snapshot its local
    // side BEFORE the reload, dropping anything written during that request.
    // With no pre-fetch snapshot to diff against this covers the never-pushed
    // create only, not a mid-GET edit to a child the answer already knows.
    const localChild: Child = { id: 'localA', first: 'Ann', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild], selectedChildId: 'localA' });
    let resolveLoad!: (v: any) => void;
    vi.mocked(loadFromServer).mockReturnValueOnce(new Promise((r) => { resolveLoad = r; }) as any);

    const adopted = s().adopt('https://new.lan', 'tok');
    await flush();
    useAppStore.setState((st) => ({
      children: [...st.children, { id: 'localB', first: 'Bo', last: '', birth: NOW, color: '#eee' }],
    }));

    resolveLoad({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Ann', last: '', birth: NOW }],
      entries: [], timers: [], selectedChildId: '501',
      lastFeed: {}, measurements: [],
    });
    await adopted;

    expect(s().children.map((c) => c.id)).toEqual(['localB', 'localA']);
  });

  it('keeps every child\'s feeding prefill through the post-adopt reload', async () => {
    // adopt has its own copy of `applyServerLoad`'s set(), so the "explicit key
    // AFTER the ...data spread" rule has to be pinned at both sites. Taking the
    // reload wholesale replaces the whole map with the server-keyed single
    // entry: the sibling's prefill gone, the survivor filed under a server id
    // nothing reads.
    const mira: Child = { id: 'localM', first: 'Mira', last: '', birth: NOW, color: '#fff' };
    const ivo: Child = { id: 'localI', first: 'Ivo', last: '', birth: NOW, color: '#eee' };
    useAppStore.setState({
      children: [mira, ivo],
      selectedChildId: 'localM',
      lastFeed: { localI: { feedType: 'solid', method: 'self' } },
    });
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c, i) => (c.serverId == null ? { ...c, serverId: 501 + i } : c)),
      entries: state.entries,
      measurements: state.measurements,
    }));
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [
        { id: '501', serverId: 501, first: 'Mira', last: '', birth: NOW },
        { id: '502', serverId: 502, first: 'Ivo', last: '', birth: NOW },
      ],
      entries: [], timers: [], selectedChildId: '501',
      lastFeed: { '501': { feedType: 'breast', method: 'left' } },
      measurements: [],
    });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    expect(s().lastFeed).toEqual({
      localI: { feedType: 'solid', method: 'self' },
      localM: { feedType: 'breast', method: 'left' },
    });
  });

  it('keeps running timers when the post-adopt reload\'s timers fetch failed (timers: null)', async () => {
    const localChild: Child = { id: 'localT', first: 'Tia', last: '', birth: NOW, color: '#fff' };
    const running: Timer = { id: 't-run', activity: 'sleep', saveAs: 'sleep', name: 'Sleep', start: NOW - 5 * M, childId: 'localT' };
    useAppStore.setState({ children: [localChild], selectedChildId: 'localT', timers: [running] });
    // The post-success reload answers everything except /api/timers/.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Tia', last: '', birth: NOW }],
      entries: [], measurements: [], selectedChildId: '501',
      lastFeed: {},
      timers: null,
    });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    // null ("unknown") keeps the in-memory timers; only a real timers answer
    // may replace them wholesale.
    expect(s().timers).toHaveLength(1);
    expect(s().timers[0]).toMatchObject({ id: 't-run' });
  });

  it('keeps the child\'s entries when the post-adopt reload came back INCOMPLETE', async () => {
    // The reload's notes request degraded to [], so the answer is a floor:
    // taking it wholesale would delete the history this adopt just uploaded.
    const localChild: Child = { id: 'localP', first: 'Pia', last: '', birth: NOW, color: '#fff' };
    const uploaded: Entry = { id: 'e-up', serverId: 601, childId: 'localP', type: 'note', time: NOW - 40 * 86400000, text: 'first bath', tags: [] };
    useAppStore.setState({ children: [localChild], selectedChildId: 'localP', entries: [uploaded] });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Pia', last: '', birth: NOW }],
      entries: [], measurements: [], selectedChildId: '501',
      lastFeed: {},
      timers: [],
      incompleteSlices: { '501': ['note', 'bath', 'milestone'] },
    });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    expect(s().entries.map((e) => e.id)).toEqual(['e-up']);
  });

  it('on success, upserts the adopted server into savedServers (so it appears in the reconnect list)', async () => {
    useAppStore.setState({ savedServers: [] });
    h.servers = [];

    const result = await s().adopt('https://adopted.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    expect(s().savedServers.map((x) => x.serverUrl)).toContain('https://adopted.lan');
    expect(h.servers).toHaveLength(1);
  });

  it('does NOT upsert savedServers on a guard/partial/error outcome (only on done)', async () => {
    useAppStore.setState({ savedServers: [] });
    h.servers = [];
    vi.mocked(serverHasData).mockResolvedValueOnce(true);

    const result = await s().adopt('https://guarded.lan', 'tok');

    expect(result).toEqual({ status: 'guard' });
    expect(s().savedServers).toEqual([]);
    expect(h.servers).toEqual([]);
  });

  it('against a non-empty server without override: guards instead of uploading, stays local', async () => {
    vi.mocked(serverHasData).mockResolvedValueOnce(true);

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'guard' });
    expect(uploadUnsynced).not.toHaveBeenCalled();
    expect(s().connection).toEqual({ mode: 'local' });
    expect(s().connected).toBe(true);
  });

  it('non-empty WITH uploadAnyway: dedups against a matching server child, then uploads', async () => {
    const localChild: Child = { id: 'localB', first: 'Ben', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild] });
    vi.mocked(serverHasData).mockResolvedValueOnce(true);
    const serverChild: Child = { id: '900', serverId: 900, first: 'Ben', last: '', birth: NOW, color: '#eee' };
    vi.mocked(loadFromServer)
      .mockResolvedValueOnce({ treatments: [], // the dedup fetch
        children: [serverChild], entries: [], timers: [], selectedChildId: '900',
        lastFeed: {}, measurements: [],
      })
      .mockResolvedValueOnce({ treatments: [], // the post-success reload
        children: [serverChild], entries: [], timers: [], selectedChildId: '900',
        lastFeed: {}, measurements: [],
      });
    vi.mocked(matchServerChild).mockReturnValueOnce(900);

    const result = await s().adopt('https://new.lan', 'tok', { uploadAnyway: true });

    expect(matchServerChild).toHaveBeenCalledWith(localChild, [serverChild]);
    // Attached to the existing server child (not duplicated) BEFORE uploading,
    // so uploadUnsynced sees serverId already set and skips it.
    const uploaded = vi.mocked(uploadUnsynced).mock.calls[0][0];
    expect(uploaded.children.find((c) => c.id === 'localB')?.serverId).toBe(900);
    expect(result).toEqual({ status: 'done' });
  });

  it('when uploadUnsynced leaves a record serverId==null: returns partial, stays local', async () => {
    const localChild: Child = { id: 'localC', first: 'Cara', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild] });
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children, // unchanged: the push never completed
      entries: state.entries,
      measurements: state.measurements,
    }));

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'partial' });
    expect(s().connection).toEqual({ mode: 'local' });
    expect(s().children.find((c) => c.id === 'localC')?.serverId).toBeUndefined();
  });

  it('when serverHasData throws: returns error, stays local', async () => {
    vi.mocked(serverHasData).mockRejectedValueOnce(new Error('bad token'));

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'error', message: 'bad token' });
    expect(s().connection).toEqual({ mode: 'local' });
    expect(uploadUnsynced).not.toHaveBeenCalled();
  });

  it('server-switch reset: adopting a DIFFERENT server clears serverIds stamped by an abandoned adoption (persists across a simulated app restart)', async () => {
    const childA: Child = { id: 'localD', first: 'Dee', last: '', birth: NOW, color: '#fff' };
    const childB: Child = { id: 'localE', first: 'Eve', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [childA, childB] });
    // Server A: only childA's push succeeds, so the result is `partial` and the
    // persisted adopt target stays pointed at server A (an abandoned adoption).
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => (c.id === 'localD' ? { ...c, serverId: 111 } : c)),
      entries: state.entries,
      measurements: state.measurements,
    }));

    const first = await s().adopt('https://server-a.lan', 'tok');
    expect(first).toEqual({ status: 'partial' });
    expect(s().children.find((c) => c.id === 'localD')?.serverId).toBe(111);

    // Simulate the app being killed between the abandoned attempt and this
    // retry: durable storage is the only thing carrying the prior target
    // forward, so stub `loadAdoptTarget` rather than relying on the previous
    // call's `saveAdoptTarget` landing in the same in-memory mock.
    vi.mocked(loadAdoptTarget).mockResolvedValueOnce('https://server-a.lan');

    // Adopting a DIFFERENT server must clear the stale serverId from A BEFORE
    // uploading, or childA would be wrongly skipped as "already synced" (to
    // the wrong server).
    await s().adopt('https://server-b.lan', 'tok');
    const secondUpload = vi.mocked(uploadUnsynced).mock.calls[1][0];
    expect(secondUpload.children.every((c) => c.serverId == null)).toBe(true);
  });

  it('server-switch reset fires purely off a persisted target (loadAdoptTarget -> "A"), even with no prior adopt() call in this session', async () => {
    const stamped: Child = { id: 'localZ', serverId: 111, first: 'Zed', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [stamped] });
    vi.mocked(loadAdoptTarget).mockResolvedValueOnce('https://server-a.lan');

    await s().adopt('https://server-b.lan', 'tok');

    const uploaded = vi.mocked(uploadUnsynced).mock.calls[0][0];
    expect(uploaded.children.find((c) => c.id === 'localZ')?.serverId).toBeUndefined();
  });

  it('on full success, an expecting child (deliberately never uploaded) survives the post-success reload instead of being dropped', async () => {
    const bornChild: Child = { id: 'localBorn', first: 'Amy', last: '', birth: NOW, color: '#fff' };
    const expectingChild: Child = {
      id: 'localDue',
      first: 'Sky',
      last: '',
      birth: NOW + 30 * 86400000,
      color: '#eee',
      expected: true,
    };
    useAppStore.setState({ children: [bornChild, expectingChild], selectedChildId: 'localDue' });
    // Mirror uploadUnsynced's real contract: an expecting child is deliberately
    // skipped and never gets a serverId, unlike this block's default mock.
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => (c.serverId == null && !c.expected ? { ...c, serverId: 501 } : c)),
      entries: state.entries,
      measurements: state.measurements,
    }));
    // The expecting child was never uploaded, so it is absent from the reload
    // too, exactly the case that must not wipe it from `children`.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Amy', last: '', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'done' });
    const stillThere = s().children.find((c) => c.id === 'localDue');
    expect(stillThere).toBeDefined();
    expect(stillThere?.expected).toBe(true);
    expect(stillThere?.birth).toBe(expectingChild.birth);
    // Selection must not silently jump to the server's first child.
    expect(s().selectedChildId).toBe('localDue');
    expect(s().children.some((c) => c.id === s().selectedChildId)).toBe(true);
  });

  it('on full success, a note entry belonging to the expecting child is not treated as leftover work and survives the reload', async () => {
    const bornChild: Child = { id: 'localBorn', first: 'Amy', last: '', birth: NOW, color: '#fff' };
    const expectingChild: Child = {
      id: 'localDue',
      first: 'Sky',
      last: '',
      birth: NOW + 30 * 86400000,
      color: '#eee',
      expected: true,
    };
    // `heldBack: true` is what `commitWrite` stamps at write time when the
    // owner has no `serverId` and is `expected`. It is a stored fact, not
    // something re-derived at merge time.
    const note: Entry = { id: 'noteDue', childId: 'localDue', tags: [], type: 'note', time: NOW, text: 'Scan: 20 weeks, all clear', heldBack: true };
    useAppStore.setState({ children: [bornChild, expectingChild], entries: [note], selectedChildId: 'localBorn' });
    // The note's parent never gets a serverId, so the note is skipped too (no
    // server child to attach it to) and stays serverId==null: the case that
    // must be excluded from `stillUnsynced`.
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => (c.serverId == null && !c.expected ? { ...c, serverId: 501 } : c)),
      entries: state.entries,
      measurements: state.measurements,
    }));
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '501', serverId: 501, first: 'Amy', last: '', birth: NOW }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
    });

    const result = await s().adopt('https://new.lan', 'tok');

    // The held-back note must NOT read as failed or leftover work.
    expect(result).toEqual({ status: 'done' });
    const stillThere = s().entries.find((e) => e.id === 'noteDue');
    expect(stillThere).toBeDefined();
    expect(stillThere?.childId).toBe('localDue');
  });

  it('Fix 3: clears heldBack once a previously-withheld note is actually pushed, even on a partial outcome', async () => {
    // `localBorn` was expecting when this note was written and has since been
    // confirmed born, but in local mode nothing ever pushed it, so the note
    // still carries heldBack: true with no serverId. `localStuck` deliberately
    // fails to push, so the result is `partial` and the set() right after
    // uploadUnsynced is the FINAL state, not papered over by a reload.
    const bornChild: Child = { id: 'localBorn', first: 'Amy', last: '', birth: NOW, color: '#fff' };
    const stuckChild: Child = { id: 'localStuck', first: 'Stuck', last: '', birth: NOW, color: '#eee' };
    const note: Entry = { id: 'noteWasDue', childId: 'localBorn', tags: [], type: 'note', time: NOW, text: 'now-born note', heldBack: true };
    useAppStore.setState({ children: [bornChild, stuckChild], entries: [note], selectedChildId: 'localBorn' });
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => (c.id === 'localBorn' ? { ...c, serverId: 501 } : c)),
      entries: state.entries.map((e) => (e.id === 'noteWasDue' ? { ...e, serverId: 601 } : e)),
      measurements: state.measurements,
    }));

    const result = await s().adopt('https://new.lan', 'tok');

    expect(result).toEqual({ status: 'partial' });
    const pushedNote = s().entries.find((e) => e.id === 'noteWasDue');
    expect(pushedNote?.serverId).toBe(601);
    // heldBack must be cleared in the same update that stamps a real serverId,
    // mirroring flushUnsynced. Nothing downstream depends on it yet, but the
    // stored fact must not contradict its own contract.
    expect(pushedNote?.heldBack).not.toBe(true);
  });
});

describe('flushUnsynced (reconnect flush of offline-created children/measurements)', () => {
  beforeEach(() => {
    vi.mocked(uploadUnsynced).mockClear();
    vi.mocked(uploadUnsynced).mockImplementation(async (state) => ({
      children: state.children.map((c) => (c.serverId == null ? { ...c, serverId: 501 } : c)),
      entries: state.entries,
      measurements: state.measurements.map((m) => (m.serverId == null ? { ...m, serverId: 701 } : m)),
    }));
  });

  it('stamps a serverId==null child while online in server mode', async () => {
    const localChild: Child = { id: 'localF', first: 'Finn', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild] });

    await s().flushUnsynced();

    expect(uploadUnsynced).toHaveBeenCalled();
    // entries: [] because nothing here is held-back: an ordinary entry flows
    // through queue.ts's flushQueue only.
    expect(vi.mocked(uploadUnsynced).mock.calls[0][0].entries).toEqual([]);
    expect(s().children.find((c) => c.id === 'localF')?.serverId).toBe(501);
  });

  it('stamps a serverId==null measurement', async () => {
    useAppStore.setState({
      children: [{ id: 'c1', serverId: 42, first: 'Mira', last: 'O', birth: NOW, color: '#fff' }],
      measurements: [{ id: 'localG', childId: 'c1', kind: 'weight', value: 5, date: NOW }],
    });

    await s().flushUnsynced();

    expect(s().measurements.find((m) => m.id === 'localG')?.serverId).toBe(701);
  });

  it('stamps a held-back entry (logged against an expecting child) once its owner is synced', async () => {
    // The child's serverId is already stamped (via confirmBirth), but the entry
    // never went through the write queue (commitWrite's `expected` guard), so
    // this is its only path to the server. The heldBack flag outlives the
    // child's later confirmBirth.
    const bornChild: Child = { id: 'localP', serverId: 900, first: 'Nova', last: '', birth: NOW - 60 * M, color: '#fff' };
    const heldBack: Entry = { id: 'noteP', childId: 'localP', tags: [], type: 'note', time: NOW - 120 * M, text: 'pre-birth note', heldBack: true };
    useAppStore.setState({ children: [bornChild], entries: [heldBack] });
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children,
      entries: state.entries.map((e) => (e.serverId == null ? { ...e, serverId: 42 } : e)),
      measurements: state.measurements,
    }));

    await s().flushUnsynced();

    expect(vi.mocked(uploadUnsynced).mock.calls[0][0].entries).toEqual([heldBack]);
    expect(s().entries.find((e) => e.id === 'noteP')?.serverId).toBe(42);
  });

  it('is a no-op while offline', async () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'localH', first: 'H', last: '', birth: NOW, color: '#fff' }],
    });

    await s().flushUnsynced();

    expect(uploadUnsynced).not.toHaveBeenCalled();
  });

  it('is a no-op in local mode', async () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [{ id: 'localI', first: 'I', last: '', birth: NOW, color: '#fff' }],
    });

    await s().flushUnsynced();

    expect(uploadUnsynced).not.toHaveBeenCalled();
  });

  it('is a no-op when nothing is unsynced', async () => {
    useAppStore.setState({
      children: [{ id: 'c1', serverId: 42, first: 'Mira', last: 'O', birth: NOW, color: '#fff' }],
      measurements: [],
    });

    await s().flushUnsynced();

    expect(uploadUnsynced).not.toHaveBeenCalled();
  });

  // Two concurrent reconnect triggers (setNetworkOnline(true) plus a foreground
  // refresh()) must not both POST the same serverId==null child: that
  // duplicates it on the server.
  it('guards against overlapping flushes: a second call while one is in flight is a no-op', async () => {
    const localChild: Child = { id: 'localJ', first: 'J', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild] });
    let resolveUpload!: (v: { children: Child[]; entries: Entry[]; measurements: Measurement[] }) => void;
    vi.mocked(uploadUnsynced).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const first = s().flushUnsynced();
    const second = s().flushUnsynced();

    expect(uploadUnsynced).toHaveBeenCalledTimes(1);
    resolveUpload({ children: [{ ...localChild, serverId: 501 }], entries: [], measurements: [] });
    await first;
    await second;

    expect(uploadUnsynced).toHaveBeenCalledTimes(1);
    expect(s().children.find((c) => c.id === 'localJ')?.serverId).toBe(501);
  });

  // A wholesale `set({ children: result.children })` off the pre-await snapshot
  // clobbers a create that lands during the await; merging by id preserves it.
  it('a create landing during the in-flight upload is not dropped by the functional merge', async () => {
    const localChild: Child = { id: 'localK', first: 'K', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ children: [localChild] });
    let resolveUpload!: (v: { children: Child[]; entries: Entry[]; measurements: Measurement[] }) => void;
    vi.mocked(uploadUnsynced).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const pending = s().flushUnsynced();
    // A concurrent create lands mid-flush, simulated directly on state rather
    // than driving the whole saveChild flow.
    const newChild: Child = { id: 'localL', first: 'L', last: '', birth: NOW, color: '#eee' };
    useAppStore.setState((st) => ({ children: [...st.children, newChild] }));

    resolveUpload({ children: [{ ...localChild, serverId: 501 }], entries: [], measurements: [] });
    await pending;

    expect(s().children.find((c) => c.id === 'localL')).toBeDefined();
    expect(s().children.find((c) => c.id === 'localK')?.serverId).toBe(501);
  });

  it('an offline-created measurement persists (serverId==null) and gets stamped on reconnect', async () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 42, first: 'Mira', last: 'O', birth: NOW, color: '#fff' }],
      measurements: [],
    });
    s().openMeasurement('weight');
    s().saveMeasurement(6.2, NOW);
    await flush();
    expect(h.measPushed).toHaveLength(0);
    const created = s().measurements.find((m) => m.value === 6.2);
    expect(created).toBeDefined();
    expect(created?.serverId).toBeUndefined();

    useAppStore.setState({ offline: false });
    await s().flushUnsynced();

    expect(s().measurements.find((m) => m.value === 6.2)?.serverId).toBe(701);
  });

  it('shows a "Synced 1 item" toast when it stamps a single unsynced measurement', async () => {
    useAppStore.setState({
      children: [{ id: 'c1', serverId: 42, first: 'Mira', last: 'O', birth: NOW, color: '#fff' }],
      measurements: [{ id: 'localG', childId: 'c1', kind: 'weight', value: 5, date: NOW }],
      toast: null,
    });

    await s().flushUnsynced();

    expect(s().toast).toBe('Synced 1 item');
  });

  it('the sync toast counts both children and measurements it stamps (plural)', async () => {
    useAppStore.setState({
      children: [{ id: 'localF', first: 'Finn', last: '', birth: NOW, color: '#fff' }],
      measurements: [{ id: 'localG', childId: 'localF', kind: 'weight', value: 5, date: NOW }],
      toast: null,
    });

    await s().flushUnsynced();

    expect(s().toast).toBe('Synced 2 items');
  });

  it('does not toast when the upload leaves records unsynced (nothing actually stamped)', async () => {
    useAppStore.setState({
      children: [{ id: 'localM', first: 'M', last: '', birth: NOW, color: '#fff' }],
      toast: null,
    });
    // The push never completes: records come back with serverId still null.
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children,
      entries: state.entries,
      measurements: state.measurements,
    }));

    await s().flushUnsynced();

    expect(s().toast).toBeNull();
  });

  it('does not toast on the offline early-return (nothing synced)', async () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'localN', first: 'N', last: '', birth: NOW, color: '#fff' }],
      toast: null,
    });

    await s().flushUnsynced();

    expect(uploadUnsynced).not.toHaveBeenCalled();
    expect(s().toast).toBeNull();
  });
});

describe('selectPendingCount (offline banner pending count)', () => {
  it('sums queued entries and unsynced (serverId==null) measurements; ignores synced ones', () => {
    useAppStore.setState({
      queueCount: 2,
      measurements: [
        { id: 'm-unsynced', childId: 'c1', kind: 'weight', value: 5, date: NOW },
        { id: 'm-synced', serverId: 9, childId: 'c1', kind: 'height', value: 60, date: NOW },
      ],
    });
    expect(selectPendingCount(s())).toBe(3);
  });

  it('is queueCount alone when no measurement is unsynced', () => {
    useAppStore.setState({ queueCount: 1, measurements: [] });
    expect(selectPendingCount(s())).toBe(1);
  });

  it('counts an offline-created measurement even with an empty entry queue', () => {
    useAppStore.setState({
      queueCount: 0,
      measurements: [{ id: 'm-unsynced', childId: 'c1', kind: 'weight', value: 5, date: NOW }],
    });
    expect(selectPendingCount(s())).toBe(1);
  });
});

describe('milestone store actions', () => {
  it('logMilestone prepends a milestone entry with the catalog title and empty user tags', () => {
    useAppStore.setState({ selectedChildId: '5', entries: [], connection: null });
    useAppStore.getState().logMilestone('first-steps', 1_000_000, 'took three');
    const e = useAppStore.getState().entries[0];
    expect(e.type).toBe('milestone');
    expect(e).toMatchObject({ key: 'first-steps', text: 'First steps', note: 'took three', time: 1_000_000, childId: '5', tags: [] });
  });

  it('editMilestone updates date and note in place', () => {
    const existing: MilestoneEntry = { id: 'e-x', childId: '5', type: 'milestone', key: 'first-word', time: 1, text: 'First word', note: 'a', tags: [] };
    useAppStore.setState({ selectedChildId: '5', entries: [existing], connection: null });
    useAppStore.getState().editMilestone('e-x', 2_000_000, undefined);
    const e = useAppStore.getState().entries.find((x) => x.id === 'e-x');
    expect(e).toMatchObject({ time: 2_000_000, note: undefined });
  });
});

describe('answerMilestonePrompt', () => {
  it('appends per selected child and is idempotent', () => {
    useAppStore.setState({ selectedChildId: 'c1', answeredMilestonePrompts: {} });
    s().answerMilestonePrompt('waves-bye');
    expect(s().answeredMilestonePrompts.c1).toEqual(['waves-bye']);
    s().answerMilestonePrompt('waves-bye');
    expect(s().answeredMilestonePrompts.c1).toEqual(['waves-bye']);
    s().answerMilestonePrompt('first-word');
    expect(s().answeredMilestonePrompts.c1).toEqual(['waves-bye', 'first-word']);
  });

  it('does not touch another child\'s answered set', () => {
    useAppStore.setState({ selectedChildId: 'c1', answeredMilestonePrompts: { c2: ['crawls'] } });
    s().answerMilestonePrompt('waves-bye');
    expect(s().answeredMilestonePrompts).toEqual({ c2: ['crawls'], c1: ['waves-bye'] });
  });

  it('no-ops when no child is selected', () => {
    useAppStore.setState({ selectedChildId: '', answeredMilestonePrompts: {} });
    s().answerMilestonePrompt('waves-bye');
    expect(s().answeredMilestonePrompts).toEqual({});
  });
});

describe('walkthrough persistence', () => {
  it('completeTutorial sets tutorialSeen and persists via savePrefs', () => {
    useAppStore.setState({ tutorialSeen: false });
    s().completeTutorial();
    expect(s().tutorialSeen).toBe(true);
    expect(savePrefs).toHaveBeenCalledWith({ tutorialSeen: true });
  });

  it('hydrate applies a persisted tutorialSeen', async () => {
    h.prefs = { tutorialSeen: true };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ tutorialSeen: false });
    await s().hydrate();
    expect(s().tutorialSeen).toBe(true);
  });

  it('hydrate leaves tutorialSeen false when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ tutorialSeen: false });
    await s().hydrate();
    expect(s().tutorialSeen).toBe(false);
  });
});

describe('expecting children', () => {
  it('creates an expected child carrying the flag, and selects it', () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });

    const kids = useAppStore.getState().children;
    expect(kids).toHaveLength(1);
    expect(kids[0].expected).toBe(true);
    expect(kids[0].serverId).toBeUndefined();
    expect(useAppStore.getState().selectedChildId).toBe(kids[0].id);
  });

  it('creates a born child with no expected flag', () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Wren', last: '', birth: Date.parse('2026-01-05') });
    expect(useAppStore.getState().children[0].expected).toBeUndefined();
  });

  it('confirmBirth clears the flag and sets the real birth date', () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    const id = useAppStore.getState().children[0].id;

    const actual = Date.parse('2026-11-24');
    useAppStore.getState().confirmBirth(id, actual);

    const kid = useAppStore.getState().children[0];
    expect(kid.expected).toBe(false);
    expect(kid.birth).toBe(actual);
  });

  it('leaves the confirmed child sync-eligible', () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    const id = useAppStore.getState().children[0].id;
    useAppStore.getState().confirmBirth(id, Date.parse('2026-11-24'));

    const kid = useAppStore.getState().children[0];
    expect(kid.serverId).toBeUndefined(); // still unsynced, so the reconnect flush picks it up
    expect(kid.expected).toBe(false);
  });

  it('confirmBirth on an unknown id is a no-op', () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    const before = useAppStore.getState().children;
    useAppStore.getState().confirmBirth('nope', Date.now());
    expect(useAppStore.getState().children).toEqual(before);
  });

  it('confirmBirth on an already-born child is a no-op', () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Wren', last: '', birth: Date.parse('2026-01-05') });
    const before = useAppStore.getState().children;
    useAppStore.getState().confirmBirth(before[0].id, Date.parse('2026-11-24'));
    expect(useAppStore.getState().children).toEqual(before);
  });

  it('server mode: an expected child is not pushed, a born one is', async () => {
    useAppStore.setState({
      children: [],
      selectedChildId: '',
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
    });

    // The `!fields.expected` clause is the only thing that can block this push:
    // conn.mode === 'server' and !s.offline are both satisfied.
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    await flush();
    expect(h.childPushed).toHaveLength(0);

    // Positive control: without `expected`, the same server-mode setup does push.
    useAppStore.getState().saveChild({ first: 'Wren', last: '', birth: Date.parse('2026-01-05') });
    await flush();
    expect(h.childPushed).toHaveLength(1);
  });

  it('server mode online: a note written against an expecting child is neither pushed nor queued', async () => {
    // Queueing it would let it flush silently through `flushQueue`, which never
    // stamps a local serverId on an entry. Only `flushUnsynced`'s held-back
    // push does that, once confirmBirth gives the child a serverId, so the
    // entry must stay off the queue entirely.
    useAppStore.setState({
      children: [],
      selectedChildId: '',
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
    });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    const dueId = useAppStore.getState().children[0].id;
    useAppStore.setState({ selectedChildId: dueId });

    useAppStore.getState().openSheet('note');
    useAppStore.getState().setTE({ noteText: 'Scan: 20 weeks, all clear' });
    useAppStore.getState().save();
    await flush();

    expect(useAppStore.getState().entries).toHaveLength(1);
    expect(h.pushed).toHaveLength(0);
    expect(h.q).toHaveLength(0);
  });

  it('confirmBirth in server mode online: pushes the newly born child; keeps the local id and stamps serverId instead of rewriting it', async () => {
    useAppStore.setState({
      children: [],
      selectedChildId: '',
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
    });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    await flush();
    expect(h.childPushed).toHaveLength(0); // still expected: saveChild's own push is held back
    const localId = useAppStore.getState().children[0].id;
    expect(useAppStore.getState().selectedChildId).toBe(localId);

    const actual = Date.parse('2026-11-24');
    useAppStore.getState().confirmBirth(localId, actual);
    await flush();

    expect(h.childPushed).toHaveLength(1);
    // Pushed with the post-birth fields (real birth date, no longer expected),
    // not the stale due date.
    expect(h.childPushed[0]).toMatchObject({ expected: false, birth: actual });
    const kid = useAppStore.getState().children[0];
    // The local id is NOT rewritten to the server id: entries and measurements
    // reference it, and rewriting it would orphan them.
    expect(kid.id).toBe(localId);
    expect(useAppStore.getState().selectedChildId).toBe(localId);
    // serverId is stamped instead, so server-child ops recognise it before the
    // next refresh. The slug comes from the same response, and is what the
    // child endpoints are actually keyed by.
    expect(kid.serverId).toBe(777);
    expect(kid.slug).toBe(SERVER_SLUG);
  });

  it('confirmBirth in local mode does not attempt a push and keeps the local id', async () => {
    useAppStore.setState({ children: [], selectedChildId: '', connection: { mode: 'local' } });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: Date.parse('2026-12-01'), expected: true });
    const localId = useAppStore.getState().children[0].id;

    useAppStore.getState().confirmBirth(localId, Date.parse('2026-11-24'));
    await flush();

    expect(h.childPushed).toHaveLength(0);
    const kid = useAppStore.getState().children[0];
    expect(kid.id).toBe(localId);
    expect(kid.serverId).toBeUndefined();
    expect(useAppStore.getState().selectedChildId).toBe(localId);
  });
});

describe('held-back entries survive refresh/hydrate (regression for the blocking item)', () => {
  const expectingChild: Child = {
    id: 'localDue',
    first: 'Sky',
    last: '',
    birth: NOW + 30 * 86400000,
    color: '#eee',
    expected: true,
  };
  // `heldBack: true` is what `commitWrite` stamps at write time for an entry
  // logged against a child with no `serverId`. A stored fact, not something
  // re-derived later from `expected` or a timestamp comparison.
  const note: Entry = {
    id: 'noteDue',
    childId: 'localDue',
    tags: [],
    type: 'note',
    time: NOW,
    text: 'Scan: 20 weeks, all clear',
    heldBack: true,
  };
  const bornOnServer = { id: 'c1', first: 'Mira', last: 'O', birth: NOW - 90 * 86400000, color: '#fff' };

  it('a note written for an expecting child survives refresh() in server mode', async () => {
    // Neither the expecting child nor its note was ever pushed, so the server
    // reload naturally omits both.
    useAppStore.setState({
      children: [...s().children, expectingChild],
      entries: [note],
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [bornOnServer],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    const stillThere = s().entries.find((e) => e.id === 'noteDue');
    expect(stillThere).toBeDefined();
    expect(stillThere?.childId).toBe('localDue');
  });

  it('a note written for an expecting child survives hydrate() in server mode (app restart), when it is in the entity store but not on the queue and not on the server', async () => {
    // Cold restart: the note lives only in the durable entity store, never on
    // the queue. h.q staying empty is what distinguishes this from the
    // ordinary queued-entry case.
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [expectingChild],
      entries: [note],
      measurements: [],
      selectedChildId: 'localDue',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [bornOnServer],
      entries: [],
      timers: [],
      selectedChildId: 'c1',
      lastFeed: {},
      measurements: [],
    });

    await s().hydrate();

    expect(h.q).toEqual([]); // confirms this is the not-queued case, not mergeQueuedEntries'
    const stillThere = s().entries.find((e) => e.id === 'noteDue');
    expect(stillThere).toBeDefined();
    expect(stillThere?.childId).toBe('localDue');
  });

  it('a note written for an expecting child survives confirmBirth() then refresh() in server mode (expected clearing must not orphan it from protection)', async () => {
    // confirmBirth clears `expected` and stamps a serverId, but the note's
    // `heldBack` flag was stamped once at write time and is not touched, so
    // the note stays protected regardless of how the child's birth compares to
    // the note's own timestamp.
    useAppStore.setState({
      children: [...s().children, expectingChild],
      entries: [note],
    });
    const localId = expectingChild.id;
    // `clampBirth` can only ever produce local midnight of some day, which is
    // EARLIER than the note's own `time` (NOW), not later.
    const midnightOfNow = new Date(NOW);
    midnightOfNow.setHours(0, 0, 0, 0);
    const actualBirth = midnightOfNow.getTime();

    useAppStore.getState().confirmBirth(localId, actualBirth);
    await flush(); // let confirmBirth's own push resolve and stamp serverId

    const born = s().children.find((c) => c.id === localId);
    expect(born?.expected).toBe(false);
    expect(born?.serverId).toBe(777);

    // The server knows the child but not the note: nothing has pushed it there.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '777', serverId: 777, first: 'Sky', last: '', birth: actualBirth }],
      entries: [],
      timers: [],
      selectedChildId: '777',
      lastFeed: {},
      measurements: [],
    });

    await s().refresh();

    const stillThere = s().entries.find((e) => e.id === 'noteDue');
    expect(stillThere).toBeDefined();
    expect(stillThere?.childId).toBe(localId);
  });
});

describe('Fix 1: editing a held-back entry must not drop heldBack', () => {
  it('expecting child, write a note, edit it, then refresh() with server data lacking it: the note survives and still carries heldBack', async () => {
    useAppStore.setState({
      children: [],
      selectedChildId: '',
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
    });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: NOW + 30 * 86400000, expected: true });
    const dueId = useAppStore.getState().children[0].id;
    useAppStore.setState({ selectedChildId: dueId });

    // Write the note (create path, commitWrite stamps heldBack: true here).
    useAppStore.getState().openSheet('note');
    useAppStore.getState().setTE({ noteText: 'Scan: 20 weeks, all clear' });
    useAppStore.getState().save();
    await flush();
    const noteId = useAppStore.getState().entries[0].id;
    expect(useAppStore.getState().entries[0].heldBack).toBe(true);

    // save()'s EDIT branch rebuilds a brand-new entry object per activity type
    // rather than calling commitWrite, and used to carry across only `serverId`.
    useAppStore.getState().openEdit(noteId);
    useAppStore.getState().setTE({ noteText: 'Scan: 20 weeks, all clear (typo fixed)' });
    useAppStore.getState().save();
    await flush();

    const edited = useAppStore.getState().entries.find((e) => e.id === noteId);
    expect(edited).toBeDefined();
    expect(edited?.type === 'note' ? edited.text : undefined).toBe('Scan: 20 weeks, all clear (typo fixed)');
    expect(edited?.heldBack).toBe(true);

    // A refresh whose server data has never heard of this note must not let it
    // fall out of `entries`: with heldBack dropped, `flushUnsynced` no longer
    // owns it and the persistence subscription writes the shortened array
    // straight over durable storage.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [],
      entries: [],
      timers: [],
      selectedChildId: '',
      lastFeed: {},
      measurements: [],
    });
    await useAppStore.getState().refresh();

    const survivor = useAppStore.getState().entries.find((e) => e.id === noteId);
    expect(survivor).toBeDefined();
    expect(survivor?.heldBack).toBe(true);
  });
});

describe('Finding 1 & 2 reproductions (heldBack must be a stored fact, never inferred)', () => {
  it('Finding 1a (ordinary path): a note written earlier the same day survives confirmBirth with a realistic midnight-today birth, then refresh()', async () => {
    // `clampBirth` returns LOCAL MIDNIGHT and the confirm sheet prefills with
    // today, so a same-day note's timestamp routinely lands AFTER the birth
    // that later gets recorded for it, not before.
    useAppStore.setState({
      children: [],
      selectedChildId: '',
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
    });
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: NOW + 30 * 86400000, expected: true });
    const dueId = useAppStore.getState().children[0].id;
    useAppStore.setState({ selectedChildId: dueId });

    // Written while the child is still expecting.
    useAppStore.getState().openSheet('note');
    useAppStore.getState().setTE({ noteText: 'Kicking a lot today' });
    useAppStore.getState().save();
    await flush();
    expect(useAppStore.getState().entries).toHaveLength(1);
    const noteId = useAppStore.getState().entries[0].id;
    expect(useAppStore.getState().entries[0].childId).toBe(dueId);

    // confirmBirth with what `clampBirth` actually produces: local midnight
    // TODAY, which lands BEFORE the note's own (later, same-day) timestamp.
    const midnightOfNow = new Date(NOW);
    midnightOfNow.setHours(0, 0, 0, 0);
    const actualBirth = midnightOfNow.getTime();
    useAppStore.getState().confirmBirth(dueId, actualBirth);
    await flush();

    // The note was never pushed, so a refresh must not let the server's blank
    // slate silently drop it.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [{ id: '777', serverId: 777, first: 'Rowan', last: '', birth: actualBirth }],
      entries: [],
      timers: [],
      selectedChildId: '777',
      lastFeed: {},
      measurements: [],
    });
    await useAppStore.getState().refresh();

    const survivor = useAppStore.getState().entries.find((e) => e.id === noteId);
    expect(survivor).toBeDefined();
  });

  it('Finding 1b (overdue pregnancy): a note written after an already-past due date survives refresh() while the child is still expecting', async () => {
    // `clampDueDate` deliberately lets a past date through: an already overdue
    // pregnancy keeps its real due date.
    useAppStore.setState({
      children: [],
      selectedChildId: '',
      connection: { mode: 'server', serverUrl: 'http://x', token: 't' },
      offline: false,
    });
    const overdueDue = NOW - 10 * 86400000;
    useAppStore.getState().saveChild({ first: 'Rowan', last: '', birth: overdueDue, expected: true });
    const dueId = useAppStore.getState().children[0].id;
    useAppStore.setState({ selectedChildId: dueId });

    useAppStore.getState().openSheet('note');
    useAppStore.getState().setTE({ noteText: 'Still waiting...' });
    useAppStore.getState().save();
    await flush();
    const noteId = useAppStore.getState().entries[0].id;

    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [],
      entries: [],
      timers: [],
      selectedChildId: '',
      lastFeed: {},
      measurements: [],
    });
    await useAppStore.getState().refresh();

    const survivor = useAppStore.getState().entries.find((e) => e.id === noteId);
    expect(survivor).toBeDefined();
  });

  it("Finding 2: an ordinary QUEUED entry timestamped before its (born, synced) owner's birth is pushed exactly once, not double-pushed by flushUnsynced too", async () => {
    const bornSynced: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW, color: '#fff' };
    const queuedEntry: Entry = {
      id: 'q1',
      childId: 'c1',
      tags: [],
      type: 'note',
      time: NOW - 60 * M, // before the recorded birth: the old timestamp check's blind spot
      text: 'early log',
    };
    h.q = [queuedEntry]; // an ordinary offline write, sitting on the retry queue
    useAppStore.setState({ children: [bornSynced], entries: [queuedEntry] });
    // Make uploadUnsynced ALSO push whatever entries it is handed, so a
    // double-push shows up in `h.pushed`. Persistent rather than `Once`:
    // `flushUnsynced` never calls `uploadUnsynced` here (nothing is held back),
    // so a `Once` mock would go unconsumed and leak into a later test.
    vi.mocked(uploadUnsynced).mockImplementation(async (state) => {
      for (const e of state.entries) {
        if (e.serverId == null) h.pushed.push(e);
      }
      return {
        children: state.children,
        entries: state.entries.map((e) => (e.serverId == null ? { ...e, serverId: 42 } : e)),
        measurements: state.measurements,
      };
    });

    await s().flushQueue();
    await s().flushUnsynced();

    expect(h.pushed.filter((e: any) => e.id === 'q1')).toHaveLength(1);
    // Restore the baseline passthrough so this test's side-effecting mock
    // cannot affect anything that runs after it.
    vi.mocked(uploadUnsynced).mockImplementation(async (state) => ({
      children: state.children,
      entries: state.entries,
      measurements: state.measurements,
    }));
  });
});

describe('heldBack migration (entries written before the field existed)', () => {
  beforeEach(() => {
    // These `hydrate()` calls legitimately reach `uploadUnsynced` (a backfilled
    // entry makes `hasUnsynced` true), so pin a neutral passthrough rather than
    // inherit whatever a previous describe block left behind.
    vi.mocked(uploadUnsynced).mockImplementation(async (state) => ({
      children: state.children,
      entries: state.entries,
      measurements: state.measurements,
    }));
  });

  it('backfills heldBack on a legacy flagless entry owned by a still-expecting child, on hydrate, and it survives a later refresh', async () => {
    const expectingChild: Child = { id: 'localDue', first: 'Sky', last: '', birth: NOW + 30 * 86400000, color: '#eee', expected: true };
    // No `heldBack` field at all: exactly what an entry persisted by a
    // pre-fix version of the app looks like on disk.
    const legacyNote: Entry = { id: 'legacyNote', childId: 'localDue', tags: [], type: 'note', time: NOW, text: 'pre-fix note' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [expectingChild],
      entries: [legacyNote],
      measurements: [],
      selectedChildId: 'localDue',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [],
      entries: [],
      timers: [],
      selectedChildId: '',
      lastFeed: {},
      measurements: [],
    });

    await s().hydrate();

    const backfilled = s().entries.find((e) => e.id === 'legacyNote');
    expect(backfilled?.heldBack).toBe(true);

    // It must protect the note across a LATER refresh too, not just the load
    // that backfilled it.
    vi.mocked(loadFromServer).mockResolvedValueOnce({ treatments: [],
      children: [],
      entries: [],
      timers: [],
      selectedChildId: '',
      lastFeed: {},
      measurements: [],
    });
    await s().refresh();
    expect(s().entries.find((e) => e.id === 'legacyNote')).toBeDefined();
  });

  it('does not backfill a flagless entry whose owning child is NOT expecting (an ordinary already-queued-or-pushed entry)', async () => {
    const born: Child = { id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: NOW, color: '#fff' };
    const ordinary: Entry = { id: 'ord1', childId: 'c1', tags: [], type: 'note', time: NOW, text: 'ordinary' };
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [born],
      entries: [ordinary],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    vi.mocked(loadFromServer).mockRejectedValueOnce(new Error('network'));

    await s().hydrate();

    const loaded = s().entries.find((e) => e.id === 'ord1');
    expect(loaded?.heldBack).toBeFalsy();
  });
});

describe('reconcileChildren', () => {
  const kid = (over: Partial<Child> = {}): Child => ({
    id: 'x',
    first: 'Ada',
    last: '',
    birth: Date.parse('2026-01-01'),
    color: '#E8A87C',
    ...over,
  });

  it('keeps the LOCAL id when a server child matches by serverId', () => {
    const server = [kid({ id: '501', serverId: 501, first: 'Ada' })];
    const local = [kid({ id: 'child1752', serverId: 501, first: 'Ada' })];
    const out = reconcileChildren(server, local);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('child1752');
    expect(out[0].serverId).toBe(501);
  });

  it('takes the server copy of every other field on a match, except the color', () => {
    const server = [kid({ id: '501', serverId: 501, first: 'Adaline', picture: 'https://s/a.jpg', color: '#000000' })];
    const local = [kid({ id: 'child1752', serverId: 501, first: 'Ada', picture: 'file:///tmp/a.jpg', color: '#ABCDEF' })];
    const out = reconcileChildren(server, local);
    expect(out[0].first).toBe('Adaline');
    expect(out[0].picture).toBe('https://s/a.jpg');
    // Baby Buddy has no color field, so a server-side one is fabricated and
    // must never clobber the persisted local tint on hydrate/refresh/adopt.
    expect(out[0].color).toBe('#ABCDEF');
  });

  it('assigns a fresh palette tint to a server child it has never seen', () => {
    const out = reconcileChildren([kid({ id: '502', serverId: 502, color: '#000000' })], []);
    expect(out[0].color).toBe(CHILD_COLORS[0]);
  });

  it('gives two never-seen server children different tints', () => {
    const server = [kid({ id: '501', serverId: 501 }), kid({ id: '502', serverId: 502 })];
    const out = reconcileChildren(server, []);
    expect(out[0].color).not.toBe(out[1].color);
  });

  it('does not hand a new server child a tint a local child already wears', () => {
    const local = [kid({ id: 'local1', color: CHILD_COLORS[0] })];
    const out = reconcileChildren([kid({ id: '501', serverId: 501 })], local);
    expect(out.find((c) => c.id === '501')?.color).toBe(CHILD_COLORS[1]);
  });

  it('does not reissue a matched sibling tint to a new child the server listed FIRST', () => {
    // Baby Buddy orders /api/children/ by name, not by creation, so a new child
    // whose name sorts first arrives AHEAD of the one this device already knows
    // (which almost always wears CHILD_COLORS[0]). Seeding the tint search only
    // with never-pushed locals made the answer depend on that ordering.
    const local = [kid({ id: 'cA', serverId: 501, color: CHILD_COLORS[0] })];
    const server = [kid({ id: '502', serverId: 502 }), kid({ id: '501', serverId: 501 })];
    const out = reconcileChildren(server, local);
    expect(out.map((c) => [c.id, c.color])).toEqual([
      ['502', CHILD_COLORS[1]],
      ['cA', CHILD_COLORS[0]],
    ]);
  });

  it('gives every child a distinct tint whatever order the server lists them in', () => {
    // One matched local, one never-pushed local, and two new arrivals
    // interleaved so the matched one comes after a new one.
    const local = [
      kid({ id: 'cA', serverId: 501, color: CHILD_COLORS[0] }),
      kid({ id: 'cB', color: CHILD_COLORS[1] }),
    ];
    const server = [
      kid({ id: '503', serverId: 503 }),
      kid({ id: '501', serverId: 501 }),
      kid({ id: '502', serverId: 502 }),
    ];
    const colors = reconcileChildren(server, local).map((c) => c.color);
    expect(colors).toHaveLength(4);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('adds a server child the app has never seen, keeping its server-derived id', () => {
    const out = reconcileChildren([kid({ id: '502', serverId: 502 })], []);
    expect(out.map((c) => c.id)).toEqual(['502']);
  });

  it('keeps a local child that has never been pushed', () => {
    const local = [kid({ id: 'child999' })]; // no serverId
    const out = reconcileChildren([kid({ id: '501', serverId: 501 })], local);
    expect(out.map((c) => c.id)).toEqual(['child999', '501']);
  });

  it('never duplicates a child that is both local-with-serverId and on the server', () => {
    const server = [kid({ id: '501', serverId: 501 })];
    const local = [kid({ id: 'child1752', serverId: 501 })];
    expect(reconcileChildren(server, local)).toHaveLength(1);
  });

  it('prepends local-only children and preserves the server order', () => {
    const server = [kid({ id: '501', serverId: 501 }), kid({ id: '502', serverId: 502 })];
    const local = [kid({ id: 'localA' }), kid({ id: 'localB' })];
    expect(reconcileChildren(server, local).map((c) => c.id)).toEqual(['localA', 'localB', '501', '502']);
  });

  it('drops a local child whose serverId is no longer on the server', () => {
    // The server is authoritative for children it knows about.
    const out = reconcileChildren([], [kid({ id: 'child1752', serverId: 501 })]);
    expect(out).toEqual([]);
  });

  it('returns an empty list when both sides are empty', () => {
    expect(reconcileChildren([], [])).toEqual([]);
  });

  it('drops a never-pushed local child whose id collides with a server child id', () => {
    const server = [kid({ id: 'c1', serverId: 501 })];
    const local = [kid({ id: 'c1' })]; // no serverId, id happens to collide
    const out = reconcileChildren(server, local);
    expect(out.map((c) => c.id)).toEqual(['c1']);
    const ids = out.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // The third argument is the caller's PRE-FETCH snapshot: what the local list
  // held when the request went out. Anything that differs from it changed while
  // the fetch was in flight, so the answer in hand predates it.
  describe('with a pre-fetch snapshot', () => {
    it('still takes the server copy for a child that did not change during the fetch', () => {
      const before = [kid({ id: 'c1', serverId: 501, first: 'Ada' })];
      const local = before; // untouched: the same objects, the same values
      const server = [kid({ id: '501', serverId: 501, first: 'Adaline', slug: 'adaline' })];
      const out = reconcileChildren(server, local, before);
      expect(out[0].first).toBe('Adaline');
      expect(out[0].slug).toBe('adaline');
      expect(out[0].id).toBe('c1');
    });

    it('takes the server copy when the local record was rebuilt but holds the same values', () => {
      // Reference equality is not the test: a map() that rebuilds every child
      // without changing a field is not an edit.
      const before = [kid({ id: 'c1', serverId: 501, first: 'Ada' })];
      const local = [{ ...before[0] }];
      const out = reconcileChildren([kid({ id: '501', serverId: 501, first: 'Adaline' })], local, before);
      expect(out[0].first).toBe('Adaline');
    });

    it('keeps every local field of a child that changed during the fetch', () => {
      const before = [kid({ id: 'c1', serverId: 501, first: 'Ada', picture: null })];
      const local = [kid({ id: 'c1', serverId: 501, first: 'Ada', picture: 'file:///pick.jpg' })];
      const server = [kid({ id: '501', serverId: 501, first: 'Adaline', picture: null })];
      const out = reconcileChildren(server, local, before);
      expect(out[0].picture).toBe('file:///pick.jpg');
      expect(out[0].first).toBe('Ada');
    });

    it('cannot strand a preserved child without its serverId, because that is the match key', () => {
      const before = [kid({ id: 'c1', serverId: 501, first: 'Ada' })];
      const local = [kid({ id: 'c1', serverId: 501, first: 'Edited' })];
      const out = reconcileChildren([kid({ id: '501', serverId: 501 })], local, before);
      expect(out[0].serverId).toBe(501);
    });

    it('keeps a child created during the fetch even when the answer has never seen it', () => {
      // The push landed mid-fetch and stamped a serverId, but the GET went out
      // before the POST, so the answer cannot list it. Absent from the answer
      // means "deleted server-side"; absent from the SNAPSHOT means brand new,
      // and outranks it.
      const before = [kid({ id: 'c1', serverId: 501 })];
      const local = [kid({ id: 'c1', serverId: 501 }), kid({ id: 'new1', serverId: 777, first: 'Nova' })];
      const out = reconcileChildren([kid({ id: '501', serverId: 501 })], local, before);
      expect(out.map((c) => c.id)).toEqual(['new1', 'c1']);
      expect(out[0].serverId).toBe(777);
    });

    it('still drops a child deleted server-side that nothing touched locally', () => {
      const before = [kid({ id: 'c1', serverId: 501 })];
      expect(reconcileChildren([], before, before)).toEqual([]);
    });

    it('re-adds a child deleted DURING the fetch under its old local id and tint', () => {
      // `deleteChild` removed it while the GET was in flight, so the answer
      // still lists it and puts it back. What matters is the id it returns
      // under: a queued entry written against that child still carries the
      // LOCAL one, and `childServerIdFor` could never resolve a server-derived
      // one again.
      const before = [kid({ id: 'c1', serverId: 501, color: '#ABCDEF' })];
      const out = reconcileChildren([kid({ id: '501', serverId: 501 })], [], before);
      expect(out.map((c) => c.id)).toEqual(['c1']);
      expect(out[0].color).toBe('#ABCDEF');
    });

    it('does not hand a new server child the tint of one deleted during the fetch', () => {
      const before = [kid({ id: 'c1', serverId: 501, color: CHILD_COLORS[0] })];
      const out = reconcileChildren(
        [kid({ id: '502', serverId: 502 }), kid({ id: '501', serverId: 501 })],
        [],
        before,
      );
      expect(out.find((c) => c.id === '502')?.color).toBe(CHILD_COLORS[1]);
    });

    it('behaves exactly as before when no snapshot is given', () => {
      const local = [kid({ id: 'c1', serverId: 501, first: 'Ada' })];
      const server = [kid({ id: '501', serverId: 501, first: 'Adaline' })];
      expect(reconcileChildren(server, local)).toEqual(reconcileChildren(server, local, local));
    });
  });
});

describe('nap-window persistence', () => {
  it('the store boots on 07:00-19:00, preserving the old hardcoded behaviour', () => {
    expect(s().napWindowStartMin).toBe(420);
    expect(s().napWindowEndMin).toBe(1140);
  });

  it('setNapWindow updates both endpoints and persists them together', () => {
    s().setNapWindow(480, 1200);
    expect(s().napWindowStartMin).toBe(480);
    expect(s().napWindowEndMin).toBe(1200);
    expect(savePrefs).toHaveBeenCalledWith({ napWindowStartMin: 480, napWindowEndMin: 1200 });
  });

  it('setNapWindow accepts midnight (0) rather than treating it as unset', () => {
    s().setNapWindow(0, 720);
    expect(s().napWindowStartMin).toBe(0);
    expect(savePrefs).toHaveBeenCalledWith({ napWindowStartMin: 0, napWindowEndMin: 720 });
  });

  it('setNapWindow accepts an inverted pair, which wraps midnight', () => {
    s().setNapWindow(1200, 240);
    expect(s().napWindowStartMin).toBe(1200);
    expect(s().napWindowEndMin).toBe(240);
  });

  it('setNapWindow clamps out-of-day input before storing it', () => {
    s().setNapWindow(-60, 5000);
    expect(s().napWindowStartMin).toBe(0);
    expect(s().napWindowEndMin).toBe(1439);
    expect(savePrefs).toHaveBeenCalledWith({ napWindowStartMin: 0, napWindowEndMin: 1439 });
  });

  it('hydrate applies a persisted nap window', async () => {
    h.prefs = { napWindowStartMin: 390, napWindowEndMin: 1110 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().napWindowStartMin).toBe(390);
    expect(s().napWindowEndMin).toBe(1110);
  });

  it('hydrate applies a persisted midnight boundary, which a truthy guard would drop', async () => {
    // 0 is a legitimate wall-clock value, so a truthy guard would silently
    // reset it to 07:00.
    h.prefs = { napWindowStartMin: 0, napWindowEndMin: 720 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().napWindowStartMin).toBe(0);
    expect(s().napWindowEndMin).toBe(720);
  });

  it('hydrate clamps a persisted value from outside the day', async () => {
    h.prefs = { napWindowStartMin: -5, napWindowEndMin: 99999 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().napWindowStartMin).toBe(0);
    expect(s().napWindowEndMin).toBe(1439);
  });

  it('hydrate leaves the window alone when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ napWindowStartMin: 480, napWindowEndMin: 1200 });
    await s().hydrate();
    expect(s().napWindowStartMin).toBe(480);
    expect(s().napWindowEndMin).toBe(1200);
  });

  it('hydrate applies one endpoint independently of the other', async () => {
    h.prefs = { napWindowEndMin: 1230 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().napWindowStartMin).toBe(420); // untouched default
    expect(s().napWindowEndMin).toBe(1230);
  });
});

describe('auto-refresh persistence', () => {
  it('boots with auto-refresh off and the default interval', () => {
    expect(s().autoRefreshEnabled).toBe(false);
    expect(s().autoRefreshIntervalSec).toBe(60);
  });

  it('setAutoRefreshEnabled updates and persists the flag', () => {
    s().setAutoRefreshEnabled(true);
    expect(s().autoRefreshEnabled).toBe(true);
    expect(savePrefs).toHaveBeenCalledWith({ autoRefreshEnabled: true });
  });

  it('setAutoRefreshInterval clamps before storing and persisting', () => {
    s().setAutoRefreshInterval(5);
    expect(s().autoRefreshIntervalSec).toBe(10);
    expect(savePrefs).toHaveBeenCalledWith({ autoRefreshIntervalSec: 10 });
    s().setAutoRefreshInterval(999999);
    expect(s().autoRefreshIntervalSec).toBe(3600);
    expect(savePrefs).toHaveBeenCalledWith({ autoRefreshIntervalSec: 3600 });
    s().setAutoRefreshInterval(NaN);
    expect(s().autoRefreshIntervalSec).toBe(60);
    expect(savePrefs).toHaveBeenCalledWith({ autoRefreshIntervalSec: 60 });
  });

  it('hydrate applies persisted auto-refresh prefs', async () => {
    h.prefs = { autoRefreshEnabled: true, autoRefreshIntervalSec: 120 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().autoRefreshEnabled).toBe(true);
    expect(s().autoRefreshIntervalSec).toBe(120);
  });

  it('hydrate clamps a persisted interval from outside the range', async () => {
    h.prefs = { autoRefreshIntervalSec: 1 };
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    await s().hydrate();
    expect(s().autoRefreshIntervalSec).toBe(10);
  });

  it('hydrate leaves auto-refresh alone when nothing was persisted', async () => {
    h.prefs = {};
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    useAppStore.setState({ autoRefreshEnabled: true, autoRefreshIntervalSec: 300 });
    await s().hydrate();
    expect(s().autoRefreshEnabled).toBe(true);
    expect(s().autoRefreshIntervalSec).toBe(300);
  });
});

describe('nap classification', () => {
  // openSheet('sleep') opens a 90-minute interval ending "now", so the draft's
  // START is now - 90min. That start, not `now`, is the classifying instant.
  const at = (h: number, m = 0) => new Date(2026, 0, 15, h, m, 0).getTime();

  it('openSheet seeds nap=true for a draft starting inside the window', () => {
    useAppStore.setState({ now: at(14) }); // start 12:30, inside 07:00-19:00
    s().openSheet('sleep');
    expect(s().te.nap).toBe(true);
  });

  it('openSheet seeds nap=false for a draft starting outside the window', () => {
    useAppStore.setState({ now: at(3) }); // start 01:30, outside
    s().openSheet('sleep');
    expect(s().te.nap).toBe(false);
  });

  it('openSheet classifies on the draft START, not on now', () => {
    // 07:30 now, so the 90-minute draft started at 06:00, before the window
    // opens. The old rule looked at `now` and called this a nap.
    useAppStore.setState({ now: at(7, 30) });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(false);
  });

  it('openSheet follows a custom window', () => {
    // Window 10:00-13:00. At 11:00 the 90-minute draft starts at 09:30, before
    // the window opens, so it is night sleep even though the default 07:00
    // window would have called it a nap.
    useAppStore.setState({ now: at(11), napWindowStartMin: 600, napWindowEndMin: 780 });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(false);

    // Half an hour later the draft starts at 10:00, exactly on the inclusive
    // start boundary, so it flips to a nap.
    useAppStore.setState({ now: at(11, 30) });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(true);
  });

  it('openSheet honours a window that wraps midnight', () => {
    // Naps run 20:00 to 04:00. A draft ending at 02:00 started at 00:30.
    useAppStore.setState({ now: at(2), napWindowStartMin: 1200, napWindowEndMin: 240 });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(true);
  });

  it('openSheet treats start === end as no nap window at all', () => {
    useAppStore.setState({ now: at(14), napWindowStartMin: 420, napWindowEndMin: 420 });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(false);
  });

  it('openTimerEdit seeds nap from the running timer start, not from now', () => {
    useAppStore.setState({
      now: at(20),
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: at(13), saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    // Started 13:00, still running at 20:00: still a nap.
    expect(s().te.nap).toBe(true);
  });

  it('openTimerEdit lets an explicit timer flag beat the window', () => {
    useAppStore.setState({
      now: at(14),
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: at(13), nap: false, saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    expect(s().te.nap).toBe(false);
  });

  it('openTimerEdit follows a custom window', () => {
    useAppStore.setState({
      now: at(11),
      napWindowStartMin: 600,
      napWindowEndMin: 780, // 10:00-13:00
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: at(9), saveAs: 'sleep' }],
    });
    s().openTimerEdit('t1');
    expect(s().te.nap).toBe(false); // started 09:00, before the window opens
  });

  it('setNap flips the draft, and save() keeps the manual choice', () => {
    useAppStore.setState({ now: at(14) });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(true); // auto-seeded
    s().setNap(false);
    expect(s().te.nap).toBe(false);
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.nap).toBe(false); // no "user touched it" flag needed
  });

  it('setNap can also force a nap out of a night-time draft', () => {
    useAppStore.setState({ now: at(3) });
    s().openSheet('sleep');
    expect(s().te.nap).toBe(false);
    s().setNap(true);
    s().save();
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.nap).toBe(true);
  });

  it('stopTimer classifies the finished sleep with the configured window', () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [SYNCED_C1],
      selectedChildId: SYNCED_C1.id,
      now: at(11),
      napWindowStartMin: 600,
      napWindowEndMin: 780, // 10:00-13:00
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: at(9), saveAs: 'sleep', childId: SYNCED_C1.id }],
    });
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.nap).toBe(false); // started 09:00, before the window opens
  });

  it('stopTimer classifies on the timer start, not on the wake', () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [SYNCED_C1],
      selectedChildId: SYNCED_C1.id,
      now: at(20),
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: at(13), saveAs: 'sleep', childId: SYNCED_C1.id }],
    });
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    // Woke at 20:00, outside the window, but started at 13:00 inside it. The
    // old wake-time rule called this night sleep.
    expect(e.nap).toBe(true);
  });

  it('stopTimer keeps an explicit nap flag set on the timer', () => {
    useAppStore.setState({
      connection: { mode: 'local' },
      children: [SYNCED_C1],
      selectedChildId: SYNCED_C1.id,
      now: at(14),
      timers: [{ id: 't1', activity: 'sleep', name: 'Sleep', start: at(13), nap: false, saveAs: 'sleep', childId: SYNCED_C1.id }],
    });
    s().stopTimer('t1');
    const e = s().entries[0] as Extract<Entry, { type: 'sleep' }>;
    expect(e.nap).toBe(false);
  });
});


// "Updating a child's photo on Android does nothing": returning from the OS
// image picker fires AppState 'active', which becomes a `refresh()`. That
// refresh resolved into `reconcileChildren`, which rebuilt every matched child
// as `{ ...serverChild, id: local.id, color: local.color }`, so `picture` came
// from an answer composed BEFORE the save went out and a refresh landing in
// that window silently reverted the edit (a child created in it disappeared
// outright). These tests pin the interleavings that used to lose the write.
describe('a refresh in flight during a child edit must not overwrite the edit (photo bug)', () => {
  const BIRTH = NOW - 90 * 86400000;
  const LOCAL: Child = {
    id: 'c1',
    serverId: 501,
    first: 'Mira',
    last: 'O',
    birth: BIRTH,
    color: '#fff',
    slug: 'mira-o',
    picture: null,
  };
  const PHOTO = { uri: 'file:///cache/pick.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };

  // What the server answers a GET issued BEFORE the photo PATCH landed.
  const staleLoad = (over: Partial<Child> = {}) => ({
    children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, slug: 'mira-o', picture: null, ...over }],
    entries: [],
    timers: [],
    selectedChildId: '501',
    lastFeed: {},
    measurements: [],
    treatments: [],
  });

  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  // Earlier tests queue `...Once` mock answers their own path never consumes,
  // and a leftover REJECTED load would flip `offline` here and send the save
  // down the offline branch. Reset and reinstall the two mocks these tests
  // steer, so the interleaving under test is the only variable.
  beforeEach(() => {
    vi.mocked(loadFromServer).mockReset();
    vi.mocked(loadFromServer).mockImplementation(async () => staleLoad() as any);
    vi.mocked(updateChildOnServer).mockReset();
    vi.mocked(updateChildOnServer).mockImplementation(async (_c: unknown, child: any, change: any) => {
      h.childUpdated.push(child);
      h.childUpdateChange.push(change);
      return { picture: change?.kind === 'set' ? SERVER_PIC : null, slug: 'mira-o' };
    });
    vi.mocked(pushChildToServer).mockReset();
    vi.mocked(pushChildToServer).mockImplementation(async (_c: unknown, child: any, change: any) => {
      h.childPushed.push(child);
      h.childPushChange.push(change);
      return { id: 777, slug: SERVER_SLUG, picture: change?.kind === 'set' ? SERVER_PIC : null };
    });
    useAppStore.setState({ children: [LOCAL], selectedChildId: 'c1', offline: false, toast: null });
  });

  it('CONTROL: with no refresh in flight, the photo survives the save', async () => {
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: PHOTO } });
    expect(s().children[0].picture).toBe(PHOTO.uri);
    await flush();
    expect(s().children[0].picture).toBe(SERVER_PIC);
  });

  it('a refresh landing AFTER the PATCH response leaves the stored photo alone', async () => {
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh(); // the AppState 'active' refresh, still fetching
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: PHOTO } });
    expect(s().children[0].picture).toBe(PHOTO.uri); // optimistic local URI

    await flush();
    expect(s().children[0].picture).toBe(SERVER_PIC);

    load.resolve(staleLoad()); // the in-flight GET finally answers
    await refreshP;
    await flush();

    expect(s().children[0].picture).toBe(SERVER_PIC);
  });

  it('a refresh landing BEFORE the PATCH response leaves the optimistic photo alone', async () => {
    const load = deferred<any>();
    const patch = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    vi.mocked(updateChildOnServer).mockReturnValueOnce(patch.promise as any);
    const refreshP = s().refresh();
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: PHOTO } });
    expect(s().children[0].picture).toBe(PHOTO.uri);

    load.resolve(staleLoad());
    await refreshP;
    await flush();
    expect(s().children[0].picture).toBe(PHOTO.uri);

    patch.resolve({ picture: SERVER_PIC, slug: 'mira-o' });
    await flush();
    expect(s().children[0].picture).toBe(SERVER_PIC);
  });

  it('a refresh landing first AND a PATCH that stores nothing keep the local file URI', async () => {
    const load = deferred<any>();
    const patch = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    vi.mocked(updateChildOnServer).mockReturnValueOnce(patch.promise as any);
    const refreshP = s().refresh();
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: PHOTO } });

    load.resolve(staleLoad());
    await refreshP;
    await flush();
    expect(s().children[0].picture).toBe(PHOTO.uri);

    // A 200 that carries no picture on a `set`: `res.picture ?? c.picture`
    // falls back to the CURRENT value, the picked file rather than the blank
    // the refresh used to leave behind, so the device's only copy is kept.
    patch.resolve({ picture: null, slug: 'mira-o' });
    await flush();
    expect(s().children[0].picture).toBe(PHOTO.uri);
  });

  it('the same window no longer reverts a rename', async () => {
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh();
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Renamed', last: 'Nova', birth: BIRTH });
    expect(s().children[0].first).toBe('Renamed');

    await flush();
    load.resolve(staleLoad());
    await refreshP;
    await flush();

    expect(s().children[0].first).toBe('Renamed');
    expect(s().children[0].last).toBe('Nova');
  });

  it('the same window no longer reverts a birthday edit', async () => {
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh();
    await flush();

    const newBirth = BIRTH - 3 * 86400000;
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: newBirth });
    expect(s().children[0].birth).toBe(newBirth);

    await flush();
    load.resolve(staleLoad());
    await refreshP;
    await flush();

    expect(s().children[0].birth).toBe(newBirth);
  });

  it('the same window no longer reverts a gender change (which is a separate server write)', async () => {
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh();
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, gender: 'girl' });
    expect(s().children[0].gender).toBe('girl');

    await flush();
    load.resolve(staleLoad());
    await refreshP;
    await flush();

    expect(s().children[0].gender).toBe('girl');
  });

  it('a child CREATED in the same window survives, keeps its stamps and stays selected', async () => {
    // `refresh` used to snapshot `s.children` before its fetch and hand that
    // stale list over as the local side, so a child created after the snapshot
    // was in neither the server answer nor any merge. It now reads the local
    // side at APPLY time and keeps anything the pre-fetch snapshot lacked.
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh();
    await flush();

    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW });
    expect(s().children).toHaveLength(2);
    const novaId = s().children[1].id;

    load.resolve(staleLoad());
    await refreshP;
    await flush();

    expect(s().children.map((c) => c.first)).toEqual(['Nova', 'Mira']);
    const nova = s().children.find((c) => c.id === novaId);
    expect(nova?.serverId).toBe(777);
    expect(nova?.slug).toBe(SERVER_SLUG);
    // Surviving unselected would be half a fix: Home renders the selection, and
    // `saveChild` auto-selects what it just created.
    expect(s().selectedChildId).toBe(novaId);
  });

  it('an edit saved OFFLINE in the same window is not reverted in view either', async () => {
    // The child equivalent of `mergeQueuedEntries`: the edit is durably
    // recorded as a pending op AND stays on screen until it replays.
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh();
    await flush();

    useAppStore.setState({ offline: true });
    s().openEditChild('c1');
    s().saveChild({ first: 'Queued', last: 'Offline', birth: BIRTH });
    await flush();
    expect(h.pendingOps).toHaveLength(1);

    useAppStore.setState({ offline: false });
    load.resolve(staleLoad());
    await refreshP;
    await flush();

    expect(s().children[0].first).toBe('Queued');
  });

  it('re-stamps the slug a rename moved, and a later refresh does not put the old one back', async () => {
    // Baby Buddy DERIVES the slug from the name and the child endpoints are
    // keyed by it, so the PATCH response is the only place the new one comes
    // from. Holding the stale one 404s the next rename or delete, and a 404'd
    // delete is how a deleted child used to come back.
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    vi.mocked(updateChildOnServer).mockResolvedValueOnce({ picture: null, slug: 'renamed-nova' } as any);
    const refreshP = s().refresh();
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Renamed', last: 'Nova', birth: BIRTH });
    await flush();
    expect(s().children[0].slug).toBe('renamed-nova');

    load.resolve(staleLoad()); // the GET still describes the child as mira-o
    await refreshP;
    await flush();

    expect(s().children[0].slug).toBe('renamed-nova');
    expect(s().children[0].serverId).toBe(501);
  });

  it('a server-side rename of a child this device did NOT edit still arrives', async () => {
    // The fix must not become "local always wins": a rename made in Baby
    // Buddy's own web UI has to reach the app on the next refresh.
    await s().refresh();
    await flush();
    expect(s().children[0].first).toBe('Mira');

    vi.mocked(loadFromServer).mockResolvedValueOnce(staleLoad({ first: 'Miranda', slug: 'miranda-o' }) as any);
    await s().refresh();
    await flush();

    expect(s().children[0].first).toBe('Miranda');
    expect(s().children[0].slug).toBe('miranda-o');
  });

  it('applies a server-side change to an untouched sibling while keeping the edited child', async () => {
    const SIB: Child = { id: 'c2', serverId: 502, first: 'Sam', last: 'O', birth: BIRTH, color: '#0f0', slug: 'sam-o' };
    useAppStore.setState({ children: [LOCAL, SIB] });
    const twoChildren = (firstName: string) => ({
      ...staleLoad(),
      children: [
        { id: '501', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, slug: 'mira-o', picture: null },
        { id: '502', serverId: 502, first: firstName, last: 'O', birth: BIRTH, slug: 'sam-o', picture: null },
      ],
    });
    const load = deferred<any>();
    vi.mocked(loadFromServer).mockReturnValueOnce(load.promise as any);
    const refreshP = s().refresh();
    await flush();

    s().openEditChild('c1');
    s().saveChild({ first: 'Renamed', last: 'O', birth: BIRTH });
    await flush();

    load.resolve(twoChildren('Samuel')); // renamed in Baby Buddy's web UI
    await refreshP;
    await flush();

    expect(s().children.find((c) => c.id === 'c1')?.first).toBe('Renamed');
    expect(s().children.find((c) => c.id === 'c2')?.first).toBe('Samuel');
    expect(s().children.find((c) => c.id === 'c2')?.color).toBe('#0f0'); // still local
  });
});

// An edit saved while `offline` records `{op:'update', entity:'child'}`, and
// the photo it carries is recorded alongside it in `pendingPhotos` so the
// replay can upload it.
describe('a photo picked while offline is recorded for the replay', () => {
  const BIRTH = NOW - 90 * 86400000;
  const photo = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const cachePhoto = { uri: 'file:///cache/pick.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: false };
  const offlineChild = () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o', picture: null }],
      selectedChildId: 'c1',
      toast: null,
    });
  };

  it('records the durable photo against the child', async () => {
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(h.pendingPhotos.c1).toEqual({ kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' });
  });

  it('reports a plain "Updated", because the photo is no longer being dropped', async () => {
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(s().toast).toBe('Updated');
  });

  it('shows the photo straight away', async () => {
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(s().children[0].picture).toBe(photo.uri);
  });

  it('still records the rest of the edit as a pending op', async () => {
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Renamed', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(h.pendingOps).toHaveLength(1);
  });

  it('records a removal too, and blanks the picture immediately', async () => {
    offlineChild();
    useAppStore.setState((st) => ({ children: [{ ...st.children[0], picture: 'https://srv/old.jpg' }] }));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'remove' } });
    await flush();
    expect(h.pendingPhotos.c1).toEqual({ kind: 'remove' });
    expect(s().toast).toBe('Updated');
    expect(s().children[0].picture).toBeNull();
  });

  it('re-picking overwrites the record and discards the file it replaced', async () => {
    // Ten picks offline must not hold ten files until the next launch.
    const second = { ...photo, uri: 'file:///doc/childPhotos/photo-2.jpg' };
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: second } });
    await flush();
    expect(h.pendingPhotos.c1).toEqual({ kind: 'set', uri: second.uri, name: 'pick.jpg', type: 'image/jpeg' });
    expect(h.discardedPhotos).toEqual([photo.uri]);
  });

  it('warns, and records nothing, when the photo could not be made durable', async () => {
    // Web, or a copy that failed. The cache URI would be persisted, drawn as
    // the avatar, and then point at nothing once Android reclaimed the file.
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: cachePhoto } });
    await flush();
    expect(s().toast).toBe('Updated · photo not saved');
    expect(s().children[0].picture).toBeNull();
    expect(h.pendingPhotos).toEqual({});
  });

  it('reports a plain "Updated" when the offline edit carries no photo', async () => {
    offlineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Renamed', last: 'O', birth: BIRTH });
    await flush();
    expect(s().toast).toBe('Updated');
    expect(h.pendingPhotos).toEqual({});
  });

  it('records nothing in LOCAL mode, where there is no server to owe a photo to', async () => {
    offlineChild();
    useAppStore.setState({ connection: { mode: 'local' } });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(s().toast).toBe('Updated');
    expect(s().children[0].picture).toBe(photo.uri);
    expect(h.pendingPhotos).toEqual({});
  });

  it('records for a child the server has never seen, even ONLINE', async () => {
    // `BabybuddyClient.updateChild` returns before doing anything when
    // `serverId == null`, so this edit is a server no-op even on a full
    // connection: its photo is deferred like an offline one. The default mock
    // answers regardless of serverId, so this call opts into the faithful
    // "no server row" answer.
    vi.mocked(updateChildOnServer).mockResolvedValueOnce(undefined);
    offlineChild();
    useAppStore.setState((st) => ({
      offline: false,
      children: [{ ...st.children[0], serverId: undefined, slug: undefined }],
    }));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(h.pendingPhotos.c1).toEqual({ kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' });
    expect(s().children[0].picture).toBe(photo.uri);
    expect(h.pendingOps).toHaveLength(0); // no op: there is no server row to update
  });

  it('removing a photo from a never-pushed child CLEARS the pending set rather than queueing a removal', async () => {
    // Pick offline, then remove offline: a stale `set` record would upload the
    // photo the user just deleted. A create carries no photo anyway, so there
    // is nothing to tell the server.
    offlineChild();
    useAppStore.setState((st) => ({ children: [{ ...st.children[0], serverId: undefined, slug: undefined }] }));
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'remove' } });
    await flush();
    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([photo.uri]);
    expect(s().children[0].picture).toBeNull();
  });

  it('records nothing for an online edit of a synced child, whose PATCH carries the photo itself', async () => {
    offlineChild();
    useAppStore.setState({ offline: false });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo } });
    await flush();
    expect(h.pendingPhotos).toEqual({});
    expect(h.childUpdateChange).toEqual([{ kind: 'set', photo }]);
  });
});

describe('the op replay uploads the photo recorded with it', () => {
  const BIRTH = NOW - 90 * 86400000;
  const photo = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const offlineEdit = (change: PhotoChange) => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o', picture: null }],
      selectedChildId: 'c1',
      toast: null,
    });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: change });
  };

  it('sends the photo on the replayed PATCH', async () => {
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });

    await s().flushPendingOps();

    expect(h.childUpdateChange).toEqual([{ kind: 'set', photo: expect.objectContaining({ uri: photo.uri }) }]);
  });

  it('swaps the local file path for the URL the server stored', async () => {
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });

    await s().flushPendingOps();

    expect(s().children[0].picture).toBe(SERVER_PIC);
  });

  it('stamps the picture even when the response carries no slug', async () => {
    // The old guard only fired on a slug, so a response without one left the
    // child pointing at a local file path the server had just replaced.
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });
    vi.mocked(updateChildOnServer).mockResolvedValueOnce({ picture: SERVER_PIC, slug: undefined });

    await s().flushPendingOps();

    expect(s().children[0].picture).toBe(SERVER_PIC);
  });

  it('clears the record and discards the file once it has landed', async () => {
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });

    await s().flushPendingOps();

    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([photo.uri]);
  });

  it('replays a recorded removal, and takes the server’s null', async () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o', picture: 'https://srv/old.jpg' }],
      selectedChildId: 'c1',
    });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'remove' } });
    await flush();
    useAppStore.setState({ offline: false });

    await s().flushPendingOps();

    expect(h.childUpdateChange).toEqual([{ kind: 'remove' }]);
    expect(s().children[0].picture).toBeNull();
    expect(h.pendingPhotos).toEqual({});
  });

  it('keeps the record when the replay fails, so the next flush retries it', async () => {
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new Error('net'));

    await s().flushPendingOps();

    expect(h.pendingPhotos.c1).toEqual({ kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' });
    expect(h.discardedPhotos).toEqual([]);
    expect(h.pendingOps).toHaveLength(1);
  });

  it('drops the record when the child is gone server-side (404)', async () => {
    // Terminal for the op and for the photo: nothing will ever accept it, and
    // leaving the record would keep the file forever.
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new ApiError(404, 'gone'));

    await s().flushPendingOps();

    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([photo.uri]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('sends the child without a photo when the file has gone missing, and stops asking', async () => {
    offlineEdit({ kind: 'set', photo });
    await flush();
    useAppStore.setState({ offline: false });
    h.photoFileMissing = true;

    await s().flushPendingOps();

    expect(h.childUpdateChange).toEqual([{ kind: 'none' }]);
    expect(h.childUpdated).toHaveLength(1); // the name and birthday still land
    expect(h.pendingPhotos).toEqual({});
  });
});

// The CREATE twin of the block above. An offline create is pushed later by
// `flushUnsynced` -> `uploadUnsynced`, and an EXPECTING child is held back even
// with a full connection, so both defer their photo and both record it.
describe('a photo picked while creating a child is recorded when the push is deferred', () => {
  const photo = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const cachePhoto = { uri: 'file:///cache/pick.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: false };
  const created = () => s().children[s().children.length - 1];

  it('records the photo, reports a plain "Saved", and shows it', async () => {
    useAppStore.setState({ offline: true, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo } });
    await flush();
    expect(s().toast).toBe('Saved');
    expect(created().picture).toBe(photo.uri);
    expect(h.pendingPhotos[created().id]).toEqual({ kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' });
  });

  it('records an EXPECTING child’s photo even when online, because that child is held back', async () => {
    useAppStore.setState({ offline: false, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, expected: true, photo: { kind: 'set', photo } });
    await flush();
    expect(s().toast).toBe('Saved');
    expect(created().picture).toBe(photo.uri);
    expect(h.pendingPhotos[created().id]).toEqual({ kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' });
    expect(h.childPushed).toHaveLength(0); // held back
  });

  it('records nothing for an online create, whose POST carries the photo', () => {
    useAppStore.setState({ offline: false, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo } });
    expect(s().toast).toBe('Saved');
    expect(created().picture).toBe(photo.uri); // optimistic, until the POST answers
    expect(h.pendingPhotos).toEqual({});
  });

  it('warns, and records nothing, when the photo could not be made durable', async () => {
    useAppStore.setState({ offline: true, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo: cachePhoto } });
    await flush();
    expect(s().toast).toBe('Saved · photo not saved');
    expect(created().picture).toBeNull();
    expect(created().first).toBe('Nova');
    expect(h.pendingPhotos).toEqual({});
  });

  it('records nothing for an offline create in LOCAL mode', async () => {
    useAppStore.setState({ offline: true, connection: { mode: 'local' }, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo } });
    await flush();
    expect(s().toast).toBe('Saved');
    expect(created().picture).toBe(photo.uri);
    expect(h.pendingPhotos).toEqual({});
  });
});

describe('a deferred push carries the recorded photo', () => {
  const photo = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };

  it('uploadUnsynced’s pushChild sends it, and settles the record', async () => {
    // `@/data/sync` is mocked here, so reach for the real dep the store handed
    // it rather than the uploader's own behaviour. `mockClear` first:
    // `mock.calls` accumulates across tests in this file.
    useAppStore.setState({ offline: true, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo } });
    await flush();
    const created = s().children[s().children.length - 1];
    useAppStore.setState({ offline: false });
    vi.mocked(uploadUnsynced).mockClear();

    await s().flushUnsynced();
    const deps = vi.mocked(uploadUnsynced).mock.calls[0][1];
    const res = await deps.pushChild(created);

    expect(h.childPushChange).toEqual([{ kind: 'set', photo: expect.objectContaining({ uri: photo.uri }) }]);
    expect(res).toEqual({ id: 777, picture: SERVER_PIC });
    expect(h.pendingPhotos[created.id]).toBeUndefined();
    expect(h.discardedPhotos).toEqual([photo.uri]);
  });

  it('reports no picture when the child owed none, so a null cannot blank a local path', async () => {
    const plain = { id: 'plain', first: 'A', last: '', birth: NOW, color: '#fff' };
    useAppStore.setState({ offline: false, children: [plain], selectedChildId: 'plain' });
    vi.mocked(uploadUnsynced).mockClear();

    await s().flushUnsynced();
    const deps = vi.mocked(uploadUnsynced).mock.calls[0][1];
    const res = await deps.pushChild(plain);

    expect(h.childPushChange).toEqual([{ kind: 'none' }]);
    expect(res).toEqual({ id: 777, picture: undefined });
  });

  it('keeps the record when the push fails', async () => {
    useAppStore.setState({ offline: true, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo } });
    await flush();
    const created = s().children[s().children.length - 1];
    useAppStore.setState({ offline: false });
    vi.mocked(uploadUnsynced).mockClear();
    await s().flushUnsynced();
    const deps = vi.mocked(uploadUnsynced).mock.calls[0][1];
    vi.mocked(pushChildToServer).mockRejectedValueOnce(new Error('net'));

    await expect(deps.pushChild(created)).rejects.toThrow();

    expect(h.pendingPhotos[created.id]).toEqual({ kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' });
    expect(h.discardedPhotos).toEqual([]);
  });

  it('confirmBirth carries the photo the expecting child was created with', async () => {
    useAppStore.setState({ offline: false, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, expected: true, photo: { kind: 'set', photo } });
    await flush();
    const localId = s().children[s().children.length - 1].id;

    s().confirmBirth(localId, NOW);
    await flush();

    expect(h.childPushChange).toEqual([{ kind: 'set', photo: expect.objectContaining({ uri: photo.uri }) }]);
    expect(s().children.find((c) => c.id === localId)?.picture).toBe(SERVER_PIC);
    expect(h.pendingPhotos[localId]).toBeUndefined();
    expect(h.discardedPhotos).toEqual([photo.uri]);
  });

  it('flushUnsynced stamps the picture the push reported', async () => {
    useAppStore.setState({
      offline: false,
      children: [{ id: 'c1', first: 'Nova', last: 'O', birth: NOW, color: '#fff', picture: photo.uri }],
    });
    vi.mocked(uploadUnsynced).mockImplementationOnce(async (state) => ({
      children: state.children.map((c) => ({ ...c, serverId: 501, picture: SERVER_PIC })),
      entries: state.entries,
      measurements: state.measurements,
    }));

    await s().flushUnsynced();

    expect(s().children[0].serverId).toBe(501);
    expect(s().children[0].picture).toBe(SERVER_PIC);
  });
});

describe('pending photos do not outlive what they belong to', () => {
  const BIRTH = NOW - 90 * 86400000;
  const photo = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };

  it('deleting a child drops its pending photo and the file', async () => {
    useAppStore.setState({
      offline: false,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o' }],
      selectedChildId: 'c1',
    });
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    await s().deleteChild('c1');

    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([photo.uri]);
  });

  it('keeps the pending photo when the server delete fails and the child comes back', async () => {
    useAppStore.setState({
      offline: false,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o' }],
      selectedChildId: 'c1',
    });
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };
    h.childDeleteFails = true;

    await s().deleteChild('c1');

    expect(s().children).toHaveLength(1);
    expect(h.pendingPhotos.c1).toBeDefined();
    expect(h.discardedPhotos).toEqual([]);
  });

  it('keeps the pending photo when a server-backed child is deleted while OFFLINE', async () => {
    // The DELETE never goes out, so the next refresh brings this child back.
    // Discarding the photo here would be the one deletion nothing can undo.
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o' }],
      selectedChildId: 'c1',
    });
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    await s().deleteChild('c1');

    expect(h.pendingPhotos.c1).toBeDefined();
    expect(h.discardedPhotos).toEqual([]);
  });

  it('settles the pending photo for a local-only child deleted offline (it is really gone)', async () => {
    // No serverId: never pushed, so there is nothing a later refresh could
    // resurrect. Unlike the server-backed offline case above, this is final.
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: BIRTH, color: '#fff' }],
      selectedChildId: 'c1',
    });
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    await s().deleteChild('c1');

    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([photo.uri]);
  });

  it('disconnecting clears every record and sweeps every file', async () => {
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    s().disconnect();
    await flush();

    expect(h.pendingPhotos).toEqual({});
    expect(h.sweptKeeps).toEqual([[]]);
  });

  it('hydrate sweeps files nothing points at, keeping pictures and pending records', async () => {
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', picture: 'file:///doc/childPhotos/shown.jpg' }],
      entries: [],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    h.pendingPhotos.c2 = { kind: 'set', uri: 'file:///doc/childPhotos/waiting.jpg', name: 'p.jpg', type: 'image/jpeg' };

    await s().hydrate();
    await flush();

    expect(h.sweptKeeps).toHaveLength(1);
    expect([...h.sweptKeeps[0]].sort()).toEqual(['file:///doc/childPhotos/shown.jpg', 'file:///doc/childPhotos/waiting.jpg']);
  });

  it('the sweep ignores a picture that is a server URL', async () => {
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'local' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', picture: 'https://srv/media/c1.jpg' }],
      entries: [],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });

    await s().hydrate();
    await flush();

    expect(h.sweptKeeps).toEqual([[]]);
  });

  it('hydrate with no saved connection still sweeps, keeping only pending records', async () => {
    // No entity store is read on this branch, so the keep set can only come
    // from pending records: one recorded before ever connecting must survive.
    vi.mocked(loadConnection).mockResolvedValueOnce(null);
    h.pendingPhotos.c1 = { kind: 'set', uri: 'file:///doc/childPhotos/waiting.jpg', name: 'p.jpg', type: 'image/jpeg' };

    await s().hydrate();
    await flush();

    expect(h.sweptKeeps).toEqual([['file:///doc/childPhotos/waiting.jpg']]);
  });

  it('hydrate in server mode sweeps too, not just the local-mode branch', async () => {
    // Narrow on purpose: this branch also kicks off a background refresh(), and
    // the point is only that the sweep on THIS exit is not missing.
    vi.mocked(loadConnection).mockResolvedValueOnce({ mode: 'server', serverUrl: 'http://x', token: 't' });
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'c1', first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', picture: 'file:///doc/childPhotos/shown.jpg' }],
      entries: [],
      measurements: [],
      selectedChildId: 'c1',
      lastFeed: {},
      legacyLastFeed: null,
    });

    await s().hydrate();
    await flush();

    expect(h.sweptKeeps).toHaveLength(1);
    expect(h.sweptKeeps[0]).toEqual(['file:///doc/childPhotos/shown.jpg']);
  });

  it('enterLocal drops the records the server session left, and sweeps what that frees', async () => {
    // Reachable by a 401 session expiry followed by choosing local mode. The
    // child list is replaced, so a record keyed by a server-session child is
    // owed to nobody, yet the sweep reads it as a reason to keep its file.
    vi.mocked(loadEntities).mockResolvedValueOnce({
      children: [{ id: 'L1', first: 'Ada', last: 'O', birth: BIRTH, color: '#fff', picture: 'file:///doc/childPhotos/local.jpg' }],
      entries: [],
      measurements: [],
      selectedChildId: 'L1',
      lastFeed: {},
      legacyLastFeed: null,
    });
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    await s().enterLocal();
    await flush();

    expect(h.pendingPhotos).toEqual({});
    // Against the local children, NOT with `disconnect`'s empty keep set: in
    // local mode a child's picture IS the durable copy, with no server URL to
    // fall back on.
    expect(h.sweptKeeps).toEqual([['file:///doc/childPhotos/local.jpg']]);
  });

  it('a cross-origin connect drops the records that belonged to the other server', async () => {
    // The origin gate treats the local side as empty, so the children those
    // records are keyed by are gone with their ids.
    h.entityOrigin = 'https://old.lan';
    useAppStore.setState({ connection: null, connected: false, children: [], entries: [], measurements: [], selectedChildId: '' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      children: [{ id: '501', serverId: 501, first: 'Zoe', last: 'Q', birth: NOW - 30 * 86400000 }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      treatments: [],
    });
    h.pendingPhotos.cA = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    await s().connect('http://x', 't2');
    await flush();

    expect(h.pendingPhotos).toEqual({});
    expect(h.sweptKeeps).toEqual([[]]); // the server's children name no local file
  });

  it('a SAME-origin reconnect keeps them, because those children are still here', async () => {
    // The expiry-reconnect path. A photo picked before the session expired is
    // still owed by the same child, and the flush this connect kicks off is
    // what finally uploads it.
    h.entityOrigin = 'http://x';
    useAppStore.setState({ connection: null, connected: false, children: [], entries: [], measurements: [], selectedChildId: '' });
    vi.mocked(loadFromServer).mockResolvedValueOnce({
      children: [{ id: '501', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH }],
      entries: [],
      timers: [],
      selectedChildId: '501',
      lastFeed: {},
      measurements: [],
      treatments: [],
    });
    h.pendingPhotos.c1 = { kind: 'set', uri: photo.uri, name: 'pick.jpg', type: 'image/jpeg' };

    await s().connect('http://x', 't');
    await flush();

    expect(h.pendingPhotos.c1).toBeDefined();
    expect(h.sweptKeeps).toEqual([]);
  });
});

// Every consumer of a pending record reads it, awaits a network round trip,
// then clears: an unconditional clear destroys a photo recorded during that
// window, the one thing this store exists to prevent.
describe('a photo re-picked while a push is in flight survives that push', () => {
  const BIRTH = NOW - 90 * 86400000;
  const first = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const second = { uri: 'file:///doc/childPhotos/photo-2.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const rec = (uri: string) => ({ kind: 'set', uri, name: 'pick.jpg', type: 'image/jpeg' });

  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  const syncedOfflineChild = () => {
    useAppStore.setState({
      offline: true,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o', picture: null }],
      selectedChildId: 'c1',
      toast: null,
    });
  };

  it('uploadUnsynced’s pushChild leaves the newer record alone, file and all', async () => {
    // A child created offline still has `serverId == null` once the connection
    // is back, so a re-pick is deferred (no server row to PATCH) and records a
    // SECOND time while the create's POST is in flight. Clearing
    // unconditionally on that POST's success drops the newer record and
    // discards its file, with no toast to say so.
    useAppStore.setState({ offline: true, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo: first } });
    await flush();
    const created = s().children[s().children.length - 1];
    useAppStore.setState({ offline: false });
    vi.mocked(uploadUnsynced).mockClear();
    await s().flushUnsynced();
    const deps = vi.mocked(uploadUnsynced).mock.calls[0][1];

    const post = deferred<any>();
    vi.mocked(pushChildToServer).mockReturnValueOnce(post.promise as any);
    const pushing = deps.pushChild(created);
    await flush(); // the record is read and the POST is out

    // The re-pick. `updateChildOnServer` answers as the real client does for a
    // child with no server row: nothing.
    vi.mocked(updateChildOnServer).mockResolvedValueOnce(undefined);
    s().openEditChild(created.id);
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, photo: { kind: 'set', photo: second } });
    await flush();

    post.resolve({ id: 777, slug: 'nova-o', picture: SERVER_PIC });
    await pushing;

    expect(h.pendingPhotos[created.id]).toEqual(rec(second.uri));
    expect(h.discardedPhotos).toEqual([first.uri]); // the re-pick's own, never the newer file
  });

  it('the op replay leaves a photo recorded during its PATCH alone', async () => {
    syncedOfflineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: first } });
    await flush();
    useAppStore.setState({ offline: false });

    const patch = deferred<any>();
    vi.mocked(updateChildOnServer).mockReturnValueOnce(patch.promise as any);
    const flushing = s().flushPendingOps();
    await flush();
    // A re-pick, written straight into the map: reaching it through `saveChild`
    // would flip the connection state underneath the flush being tested.
    h.pendingPhotos.c1 = rec(second.uri);

    patch.resolve({ picture: SERVER_PIC, slug: 'mira-o' });
    await flushing;

    expect(h.pendingPhotos.c1).toEqual(rec(second.uri));
    expect(h.discardedPhotos).toEqual([]);
    expect(h.pendingOps).toHaveLength(0);
  });

  it('a replay that carried no photo does not clear one recorded during it', async () => {
    syncedOfflineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Renamed', last: 'O', birth: BIRTH }); // a rename, no photo
    await flush();
    useAppStore.setState({ offline: false });

    const patch = deferred<any>();
    vi.mocked(updateChildOnServer).mockReturnValueOnce(patch.promise as any);
    const flushing = s().flushPendingOps();
    await flush();
    h.pendingPhotos.c1 = rec(first.uri);

    patch.resolve({ picture: null, slug: 'mira-o' });
    await flushing;

    expect(h.pendingPhotos.c1).toEqual(rec(first.uri));
    expect(h.discardedPhotos).toEqual([]);
  });

  it('but a terminal 404 still clears whatever is there, newer or not', async () => {
    // Deliberately NOT compare-and-clear: the child is gone server-side and the
    // op goes with it, so no push will ever carry this child's photo again and
    // a record left behind holds its file forever.
    syncedOfflineChild();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: first } });
    await flush();
    useAppStore.setState({ offline: false });

    const patch = deferred<any>();
    vi.mocked(updateChildOnServer).mockReturnValueOnce(patch.promise as any);
    const flushing = s().flushPendingOps();
    await flush();
    h.pendingPhotos.c1 = rec(second.uri);

    patch.reject(new ApiError(404, 'gone'));
    await flushing;

    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([second.uri]);
  });

  it('confirmBirth leaves a photo re-picked during its POST alone', async () => {
    useAppStore.setState({ offline: false, toast: null });
    s().openAddChild();
    s().saveChild({ first: 'Nova', last: 'O', birth: NOW, expected: true, photo: { kind: 'set', photo: first } });
    await flush();
    const localId = s().children[s().children.length - 1].id;

    const post = deferred<any>();
    vi.mocked(pushChildToServer).mockReturnValueOnce(post.promise as any);
    s().confirmBirth(localId, NOW);
    await flush();
    h.pendingPhotos[localId] = rec(second.uri);

    post.resolve({ id: 777, slug: 'nova-o', picture: SERVER_PIC });
    await flush();

    expect(h.pendingPhotos[localId]).toEqual(rec(second.uri));
    expect(h.discardedPhotos).toEqual([]);
  });
});

// An online save uploads the photo on its own PATCH, so any record this child
// was still carrying names a photo it no longer owes, and a queued op that
// outlived a retryable failure would replay it over the newer one.
describe('an online save clears the record its own upload supersedes', () => {
  const BIRTH = NOW - 90 * 86400000;
  const first = { uri: 'file:///doc/childPhotos/photo-1.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const second = { uri: 'file:///doc/childPhotos/photo-2.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const third = { uri: 'file:///doc/childPhotos/photo-3.jpg', name: 'pick.jpg', type: 'image/jpeg', durable: true };
  const rec = (uri: string) => ({ kind: 'set', uri, name: 'pick.jpg', type: 'image/jpeg' });

  const syncedChild = (over: Partial<Child> = {}) => {
    useAppStore.setState({
      offline: false,
      children: [{ id: 'c1', serverId: 501, first: 'Mira', last: 'O', birth: BIRTH, color: '#fff', slug: 'mira-o', picture: null, ...over }],
      selectedChildId: 'c1',
      toast: null,
    });
  };

  // An offline photo edit whose replay then fails retryably. Both the op and
  // the record survive, which is the state the bug needs.
  const offlineEditThenFailedFlush = async () => {
    useAppStore.setState({ offline: true });
    syncedChild();
    useAppStore.setState({ offline: true });
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: first } });
    await flush();
    useAppStore.setState({ offline: false });
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new Error('net'));
    await s().flushPendingOps();
  };

  it('clears the stale record, and discards the file it named', async () => {
    await offlineEditThenFailedFlush();
    expect(h.pendingPhotos.c1).toEqual(rec(first.uri)); // the premise: it survived

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: second } });
    await flush();

    expect(h.pendingPhotos).toEqual({});
    expect(h.discardedPhotos).toEqual([first.uri]);
  });

  it('so the surviving op cannot re-upload the photo it superseded', async () => {
    await offlineEditThenFailedFlush();
    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: second } });
    await flush();
    h.childUpdateChange = [];

    await s().flushPendingOps();

    // Left uncleared, the replay is handed `{set first}` and stamps that older
    // photo's URL back over the one this save just put on the server.
    expect(h.childUpdateChange).toEqual([{ kind: 'none' }]);
  });

  it('leaves a photo recorded while that PATCH was in flight', async () => {
    // Offline mid-request and a re-pick: that record is the only thing
    // carrying the newest photo, so an unconditional clear would delete it.
    syncedChild();
    h.pendingPhotos.c1 = rec(first.uri);
    const patch = deferred<any>();
    vi.mocked(updateChildOnServer).mockReturnValueOnce(patch.promise as any);

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: second } });
    await flush(); // the pre-PATCH read has resolved, the PATCH is out
    h.pendingPhotos.c1 = rec(third.uri);

    patch.resolve({ picture: SERVER_PIC, slug: 'mira-o' });
    await flush();

    expect(h.pendingPhotos.c1).toEqual(rec(third.uri));
    expect(h.discardedPhotos).toEqual([]);
  });

  it('records nothing when the online PATCH fails, so no orphan is left behind', async () => {
    // An online edit is queued nowhere, so a record written here would never be
    // consumed and the launch sweep would protect its file forever.
    syncedChild();
    vi.mocked(updateChildOnServer).mockRejectedValueOnce(new Error('net'));

    s().openEditChild('c1');
    s().saveChild({ first: 'Mira', last: 'O', birth: BIRTH, photo: { kind: 'set', photo: second } });
    await flush();

    expect(s().toast).toBe('Could not save Mira');
    expect(h.pendingPhotos).toEqual({});
  });

  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }
});
