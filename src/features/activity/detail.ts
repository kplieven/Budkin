import { feedAmountKind, intakeLevelLabel } from '@/lib/activities';
import { fmtDur } from '@/lib/format';
import { fmtValue, unitLabel, type AmountKind } from '@/lib/units';
import { useAppStore } from '@/store/useAppStore';
import { type Timer } from '@/types/models';
import { isTimer, type TimelineItem } from './groupByDay';

const FEED_TYPE_LABEL: Record<string, string> = {
  breast: 'Breast milk',
  formula: 'Formula',
  fortified: 'Fortified',
  solid: 'Solid food',
};
const FEED_METHOD_LABEL: Record<string, string> = {
  left: 'left breast',
  right: 'right breast',
  both: 'both',
  bottle: 'bottle',
  parent: 'parent fed',
  self: 'self fed',
};

/** A feeding or pumping amount as stored, labeled in the user's units. Only ever called
 *  for measured amounts (liquid volume or solid food mass): see `feedAmountKind`. */
function fmtAmount(amount: number, kind: AmountKind = 'volume'): string {
  const system = useAppStore.getState().unitSystem;
  return `${fmtValue(amount)} ${unitLabel(kind, system)}`;
}

/**
 * One-line summary of a running timer, reading as its future entry would so a timer
 * row and the entry it becomes say the same thing, minus anything that needs an end.
 * Every field but `start` is optional on a `Timer` (they are only filled in once the
 * running timer is edited), so an unset one says nothing rather than guessing.
 */
function timerDetail(tm: Timer): string {
  const parts: string[] = [];
  switch (tm.saveAs) {
    case 'feeding':
      if (tm.feedType) parts.push(FEED_TYPE_LABEL[tm.feedType] ?? '');
      if (tm.method) parts.push(FEED_METHOD_LABEL[tm.method] ?? '');
      // Same three-way `amount` as a feeding entry: liquid volume, solid mass, or a
      // dimensionless intake level at the breast.
      if (tm.amount) {
        const kind = feedAmountKind(tm.feedType, tm.method);
        parts.push(kind === 'level' ? intakeLevelLabel(tm.amount) : fmtAmount(tm.amount, kind));
      }
      break;
    case 'sleep':
      if (tm.nap != null) parts.push(tm.nap ? 'Nap' : 'Night');
      parts.push('ongoing');
      break;
    case 'pumping':
      if (tm.amount) parts.push(fmtAmount(tm.amount));
      break;
    case 'tummy':
      if (tm.milestone) parts.push(tm.milestone);
      break;
  }
  if (tm.notes) parts.push(tm.notes);
  return parts.filter(Boolean).join(' · ');
}

/** One-line summary of a timeline item, by activity type. Shared by the History
 *  timeline and the desktop activity rail. */
export function detailFor(item: TimelineItem): string {
  // Timers are split off rather than widening the switch below, which keeps that an
  // exhaustive match over `Entry`: a newly added activity becomes a compile error
  // instead of a blank row.
  if (isTimer(item)) return timerDetail(item);
  const e = item;
  switch (e.type) {
    case 'feeding': {
      const kind = feedAmountKind(e.feedType, e.method);
      return [
        FEED_TYPE_LABEL[e.feedType] ?? '',
        FEED_METHOD_LABEL[e.method] ?? '',
        // A breast feed's `amount` is a dimensionless intake level, not a volume or mass,
        // so it is shown as its word ("A little"). Formatting it as a measurement
        // would attach a false unit (a level 2 would read as "2 fl oz").
        e.amount ? (kind === 'level' ? intakeLevelLabel(e.amount) : fmtAmount(e.amount, kind)) : '',
        e.end ? fmtDur((e.end - e.start) / 60000) : '',
        e.notes ?? '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'sleep':
      return (
        (e.nap ? 'Nap' : 'Night') +
        (e.end ? ' · ' + fmtDur((e.end - e.start) / 60000) : ' · ongoing') +
        (e.notes ? ' · ' + e.notes : '')
      );
    case 'diaper': {
      const base = [e.wet ? 'Wet' : '', e.solid ? 'Solid' : '', e.color ?? ''].filter(Boolean).join(' · ') || 'Dry';
      return e.notes ? `${base} · ${e.notes}` : base;
    }
    case 'pumping':
      return [e.amount ? fmtAmount(e.amount) : '', e.end ? fmtDur((e.end - e.start) / 60000) : '', e.notes ?? '']
        .filter(Boolean)
        .join(' · ');
    case 'tummy':
      return [e.end ? fmtDur((e.end - e.start) / 60000) : '', e.milestone ?? '', e.notes ?? '']
        .filter(Boolean)
        .join(' · ');
    case 'bath':
      return e.wash === 'full' ? 'Full bath' : 'Quick wash';
    case 'temperature': {
      // Labeled in the user's units. Read non-reactively from the store: the timeline
      // re-renders often (the per-second `now` tick, navigation) so a units toggle is
      // reflected there anyway.
      const system = useAppStore.getState().unitSystem;
      const base = `${fmtValue(e.value)} ${unitLabel('temperature', system)}`;
      return e.notes ? `${base} · ${e.notes}` : base;
    }
    case 'medication': {
      // The unit is Baby Buddy's free-text `dosage_unit`, NOT a units.ts quantity, so
      // it is shown verbatim and never converted.
      const dose = e.dosage != null ? (e.dosageUnit ? `${e.dosage} ${e.dosageUnit}` : String(e.dosage)) : '';
      return [e.name, dose, e.notes ?? ''].filter(Boolean).join(' · ');
    }
    case 'note':
      return e.text;
    case 'milestone':
      return e.text;
  }
}
