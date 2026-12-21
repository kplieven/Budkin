/**
 * Pure edit-session guard and input parser for Stepper's inline text entry. Kept free
 * of react-native imports so it is unit-testable in the node test env.
 *
 * LogSheet's ScrollView uses `keyboardShouldPersistTaps="handled"`, so tapping a feed
 * type or sibling chip while typing in the Stepper does NOT blur the TextInput first.
 * When `kind` or `system` changes (e.g. liquid volume -> solid food mass), the Stepper
 * stays mounted, resets its local draft, and unmounts the TextInput — but React Native
 * can still deliver a queued `onBlur` (or a post-submit `onBlur`) from the previous
 * edit's closure. Tagging each open edit with its unit scope and a monotonic token lets
 * `commit` reject stale, scope-mismatched, or duplicate callbacks.
 */

import type { StepperKind, UnitSystem } from '@/lib/units';

export type StepperEditScope = `${StepperKind}:${UnitSystem}`;

export interface StepperEditSession {
  scope: StepperEditScope;
  token: number;
}

export interface StepperEditGuard {
  active: StepperEditSession | null;
  nextToken: number;
}

export function stepperEditScope(kind: StepperKind, system: UnitSystem): StepperEditScope {
  return `${kind}:${system}`;
}

export function createStepperEditGuard(): StepperEditGuard {
  return { active: null, nextToken: 0 };
}

/** Open a new edit session for `scope`, returning its unique token. */
export function openStepperEdit(guard: StepperEditGuard, scope: StepperEditScope): StepperEditSession {
  const session: StepperEditSession = { scope, token: ++guard.nextToken };
  guard.active = session;
  return session;
}

/** Re-attach `session` when the TextInput mounts (including StrictMode remounts). */
export function attachStepperEdit(guard: StepperEditGuard, session: StepperEditSession | null): void {
  guard.active = session;
}

/**
 * Invalidate an open edit session (on scope change or TextInput unmount). When `expected`
 * is provided, only invalidates if that session is still the active one.
 */
export function invalidateStepperEdit(guard: StepperEditGuard, expected?: StepperEditSession | null): void {
  if (expected === undefined || guard.active === expected) {
    guard.active = null;
  }
}

/**
 * Parse a typed amount in the shown unit. Blank or unparseable text yields `null`
 * (leave the current value alone); negative numbers clamp to 0.
 */
export function parseStepperAmount(raw: string): number | null {
  const v = parseFloat(raw.replace(',', '.'));
  return Number.isFinite(v) ? Math.max(0, v) : null;
}

/**
 * Consume the active edit session if and only if it still matches `expected` (both scope
 * and token). Returns `{ accepted: false }` for stale or duplicate callbacks so the caller
 * neither commits a wrong-unit amount nor clobbers a newer edit session; otherwise closes
 * the session and returns the parsed amount (`null` for blank/unparseable text).
 */
export function commitStepperEdit(
  guard: StepperEditGuard,
  expected: StepperEditSession,
  raw: string,
): { accepted: false } | { accepted: true; amount: number | null } {
  const active = guard.active;
  if (!active || active.scope !== expected.scope || active.token !== expected.token) {
    return { accepted: false };
  }
  guard.active = null;
  return { accepted: true, amount: parseStepperAmount(raw) };
}
