import { describe, expect, it } from 'vitest';

import {
  attachStepperEdit,
  commitStepperEdit,
  createStepperEditGuard,
  invalidateStepperEdit,
  openStepperEdit,
  parseStepperAmount,
  stepperEditScope,
} from '@/components/stepperEdit';

describe('parseStepperAmount', () => {
  it('parses integers, decimals, comma decimals, and clamps negatives to 0', () => {
    expect(parseStepperAmount('120')).toBe(120);
    expect(parseStepperAmount('3.5')).toBe(3.5);
    expect(parseStepperAmount('3,5')).toBe(3.5);
    expect(parseStepperAmount('0')).toBe(0);
    expect(parseStepperAmount('-12')).toBe(0);
  });

  it('returns null for blank, unparseable, or non-finite input', () => {
    expect(parseStepperAmount('')).toBeNull();
    expect(parseStepperAmount('   ')).toBeNull();
    expect(parseStepperAmount('abc')).toBeNull();
    expect(parseStepperAmount('Infinity')).toBeNull();
  });
});

describe('stepperEdit guard', () => {
  it('commits once and rejects a follow-up blur after submit (no double-commit)', () => {
    const guard = createStepperEditGuard();
    const session = openStepperEdit(guard, stepperEditScope('volume', 'metric'));

    expect(commitStepperEdit(guard, session, '137')).toEqual({ accepted: true, amount: 137 });
    // RN frequently fires onBlur immediately after onSubmitEditing with the same closure.
    expect(commitStepperEdit(guard, session, '137')).toEqual({ accepted: false });
  });

  it('accepts a blank blur to close the edit without producing a value', () => {
    const guard = createStepperEditGuard();
    const session = openStepperEdit(guard, stepperEditScope('solid', 'imperial'));

    expect(commitStepperEdit(guard, session, '')).toEqual({ accepted: true, amount: null });
    expect(guard.active).toBeNull();
  });

  it('rejects a queued onBlur after kind or system changes and invalidates the edit', () => {
    const guard = createStepperEditGuard();
    const liquidSession = openStepperEdit(guard, stepperEditScope('volume', 'metric'));

    // Switching from liquid volume to solid food (or metric to imperial) invalidates the
    // edit during unmount/scope-change before the queued native onBlur arrives.
    invalidateStepperEdit(guard);

    expect(commitStepperEdit(guard, liquidSession, '120')).toEqual({ accepted: false });
  });

  it('rejects a delayed onBlur from a prior scope without disturbing a newly opened edit', () => {
    const guard = createStepperEditGuard();
    const liquidSession = openStepperEdit(guard, stepperEditScope('volume', 'metric'));

    invalidateStepperEdit(guard);
    const solidSession = openStepperEdit(guard, stepperEditScope('solid', 'metric'));

    // A late detach or delayed blur for the unmounted volume TextInput must neither
    // invalidate nor commit over the newly opened solid edit.
    invalidateStepperEdit(guard, liquidSession);
    expect(commitStepperEdit(guard, liquidSession, '120')).toEqual({ accepted: false });
    expect(commitStepperEdit(guard, solidSession, '45')).toEqual({ accepted: true, amount: 45 });
  });

  it('rejects a delayed onBlur from an earlier session even after switching back to the same scope', () => {
    const guard = createStepperEditGuard();
    const first = openStepperEdit(guard, stepperEditScope('volume', 'metric'));

    invalidateStepperEdit(guard);
    const second = openStepperEdit(guard, stepperEditScope('volume', 'metric'));

    expect(commitStepperEdit(guard, first, '120')).toEqual({ accepted: false });
    expect(commitStepperEdit(guard, second, '90')).toEqual({ accepted: true, amount: 90 });
  });

  it('survives a StrictMode ref detach-and-remount cycle on TextInput mount', () => {
    const guard = createStepperEditGuard();
    const session = openStepperEdit(guard, stepperEditScope('solid', 'metric'));

    attachStepperEdit(guard, session);
    invalidateStepperEdit(guard);
    attachStepperEdit(guard, session);

    expect(commitStepperEdit(guard, session, '60')).toEqual({ accepted: true, amount: 60 });
  });
});
