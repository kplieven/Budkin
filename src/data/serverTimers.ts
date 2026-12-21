/**
 * Serialize a running Timer's structural fields into (and out of) the one
 * free-form field a Baby Buddy timer exposes: `name`. `child` and `start` ride
 * natively on the BB timer, so `name` carries only the fields that shape the
 * committed entry. Freeform notes/tags and the tummy milestone text are
 * deliberately NOT carried; they stay on the device where they were typed. The
 * `v1` marker after the label versions the grammar and doubles as the "made by
 * Budkin" signal: a name without it (e.g. a timer created in Baby Buddy's own UI)
 * decodes to a generic feeding timer that is still stoppable.
 */
import { ACTIVITY_LABEL } from '@/lib/activities';
import type { ActivityType, FeedMethod, FeedType, Timer } from '@/types/models';

const SEP = ' · ';
const VERSION = 'v1';

// Reverse of ACTIVITY_LABEL: display label -> saveAs activity.
const LABEL_TO_ACTIVITY: Record<string, ActivityType> = Object.fromEntries(
  (Object.entries(ACTIVITY_LABEL) as [ActivityType, string][]).map(([k, v]) => [v, k]),
);

export interface DecodedTimer {
  saveAs: ActivityType;
  feedType?: FeedType;
  method?: FeedMethod;
  startSide?: 'left' | 'right';
  amount?: number;
  nap?: boolean;
}

/**
 * The `amt:` token is the draft's RAW `amount`, never a converted one: a liquid
 * volume (pumping, bottle/formula feeds), a solid food mass (solid feeds) in the
 * family's units, or the unitless intake level (see `INTAKE_LEVELS`) for a feed at
 * the breast. The device's units preference must not touch it, since it only picks
 * labels and this string is shared state that another device decodes when it picks
 * the timer up. The `ft:`/`m:` tokens ride alongside, so a decoder can always tell
 * which meaning an `amt:` carries (via `feedAmountKind`), which is why no separate
 * unit or level marker is needed.
 */
export function encodeTimerName(t: Timer): string {
  const toks: string[] = [VERSION];
  if (t.saveAs === 'feeding') {
    if (t.feedType) toks.push(`ft:${t.feedType}`);
    if (t.method) toks.push(`m:${t.method}`);
    if (t.startSide) toks.push(`s:${t.startSide}`);
    if (t.amount != null) toks.push(`amt:${t.amount}`);
  } else if (t.saveAs === 'pumping') {
    if (t.method) toks.push(`m:${t.method}`);
    if (t.amount != null) toks.push(`amt:${t.amount}`);
  } else if (t.saveAs === 'sleep') {
    if (t.nap === true) toks.push('nap');
  }
  return `${ACTIVITY_LABEL[t.saveAs]}${SEP}${toks.join(SEP)}`;
}

export function decodeTimerName(name: string): DecodedTimer {
  const parts = name.split(SEP);
  const saveAs = LABEL_TO_ACTIVITY[parts[0] ?? ''] ?? 'feeding';
  // No version marker => foreign timer (e.g. made in Baby Buddy's own UI).
  if (parts[1] !== VERSION) return { saveAs };
  const d: DecodedTimer = { saveAs };
  for (const tok of parts.slice(2)) {
    if (tok === 'nap') d.nap = true;
    else if (tok.startsWith('ft:')) d.feedType = tok.slice(3) as FeedType;
    else if (tok.startsWith('m:')) d.method = tok.slice(2) as FeedMethod;
    else if (tok.startsWith('s:')) d.startSide = tok.slice(2) as 'left' | 'right';
    else if (tok.startsWith('amt:')) {
      const n = Number(tok.slice(4));
      if (Number.isFinite(n)) d.amount = n;
    }
  }
  return d;
}

/** Reconstruct a local Timer from a server timer record (start already in ms). */
export function serverTimerToTimer(
  raw: { id: number; name: string; start: number },
  childId: string,
): Timer {
  const d = decodeTimerName(raw.name);
  return {
    id: `tsrv${raw.id}`,
    serverId: raw.id,
    childId,
    activity: d.saveAs,
    saveAs: d.saveAs,
    name: ACTIVITY_LABEL[d.saveAs],
    start: raw.start,
    feedType: d.feedType,
    method: d.method,
    startSide: d.startSide,
    amount: d.amount,
    nap: d.nap,
  };
}

function sameTags(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Field-by-field equality for a running Timer, comparing `tags` by element. */
export function sameTimer(a: Timer, b: Timer | undefined): boolean {
  if (b === undefined) return false;
  if (a === b) return true;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'tags') {
      if (!sameTags(a.tags, b.tags)) return false;
    } else if (a[k as keyof Timer] !== b[k as keyof Timer]) {
      return false;
    }
  }
  return true;
}

export interface ReconcileTimersOptions {
  /** Server timer ids being deleted locally (in-flight DELETE, deleted during this
   *  refresh, or queued offline in pendingOps) so a stale GET cannot resurrect them. */
  deletedServerIds?: ReadonlySet<number>;
  /** Server timer ids carrying an un-landed local edit (in-flight PATCH, edited during
   *  this refresh, or queued offline in pendingOps) so a stale GET cannot revert them. */
  editedServerIds?: ReadonlySet<number>;
}

/** The server is authoritative for timers that carry a serverId, but local-only
 *  fields (notes/tags, never sent to the server), not-yet-pushed local timers
 *  (serverId == null), and mutations written after `localBefore` was captured are
 *  preserved so a stale GET cannot drop, revert, or resurrect them. */
export function reconcileTimers(
  local: Timer[],
  server: Timer[],
  localBefore: Timer[] = local,
  opts?: ReconcileTimersOptions,
): Timer[] {
  const serverById = new Map<number, Timer>();
  for (const t of server) if (t.serverId != null) serverById.set(t.serverId, t);

  const beforeById = new Map<string, Timer>();
  for (const t of localBefore) beforeById.set(t.id, t);

  const localIds = new Set<string>();
  const localServerIds = new Set<number>();
  for (const t of local) {
    localIds.add(t.id);
    if (t.serverId != null) localServerIds.add(t.serverId);
  }

  // Any synced timer present before the fetch that was removed locally mid-fetch must not
  // be resurrected by the pre-removal GET response.
  const removedServerIds = new Set<number>();
  for (const b of localBefore) {
    if (b.serverId != null && !localIds.has(b.id) && !localServerIds.has(b.serverId)) {
      removedServerIds.add(b.serverId);
    }
  }
  const deletedServerIds = opts?.deletedServerIds;
  const editedServerIds = opts?.editedServerIds;

  const out: Timer[] = [];
  const matched = new Set<number>();
  for (const l of local) {
    if (l.serverId == null) {
      out.push(l); // pending push
      continue;
    }
    const before = beforeById.get(l.id);
    const s = serverById.get(l.serverId);
    if (!s) {
      // If this serverId was NOT already stamped before the fetch (created mid-fetch with
      // POST beating this GET, or previously unsynced and stamped mid-fetch), the GET
      // predates the POST — keep it instead of treating it as stopped elsewhere.
      if (before?.serverId !== l.serverId) out.push(l);
      continue;
    }
    matched.add(l.serverId);
    if (!sameTimer(l, before) || editedServerIds?.has(l.serverId)) {
      out.push(l);
      continue;
    }
    // Server wins for structural fields + start; local notes/tags are preserved.
    out.push({ ...s, id: l.id, notes: l.notes, tags: l.tags });
  }
  for (const s of server) {
    if (
      s.serverId != null &&
      !matched.has(s.serverId) &&
      !removedServerIds.has(s.serverId) &&
      !deletedServerIds?.has(s.serverId)
    ) {
      out.push(s);
    }
  }
  return out;
}
