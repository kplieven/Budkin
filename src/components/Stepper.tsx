import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';

import { noFocusRing } from '@/components/focusRing';
import { isHovered } from '@/components/hover';
import { Tappable } from '@/components/press';
import {
  attachStepperEdit,
  commitStepperEdit,
  createStepperEditGuard,
  invalidateStepperEdit,
  openStepperEdit,
  stepperEditScope,
  type StepperEditGuard,
  type StepperEditSession,
} from '@/components/stepperEdit';
import { Txt } from '@/components/Txt';
import { fontFamily } from '@/theme/fonts';
import { useTheme } from '@/theme/useTheme';
import { fmtStepperValue, unitLabel, type StepperKind, type UnitSystem } from '@/lib/units';

interface StepperProps {
  /** Which unit the number is in: it picks the label and how many decimals the reading
   *  holds when it sits on the step grid (a temperature keeps its tenth). */
  kind: StepperKind;
  /** The amount as stored, already in the user's units: `kind` and `system` only pick the label. */
  value: number;
  system: UnitSystem;
  onMinus: () => void;
  onPlus: () => void;
  /** Typed-in amount, as typed. */
  onChange: (amount: number) => void;
  /** The activity's accent, used for the focus border while typing. */
  color: string;
}

interface StepperDraft {
  text: string;
  session: StepperEditSession;
}

export function Stepper({ kind, value, system, onMinus, onPlus, onChange, color }: StepperProps) {
  const t = useTheme();
  const scope = stepperEditScope(kind, system);
  const [draft, setDraft] = useState<StepperDraft | null>(null); // null = not editing
  // Drop any in-progress typed draft whenever the unit kind or system changes.
  // Adjusted DURING render against the previous scope so React never paints the
  // old liquid draft under the new solid unit (or vice versa).
  const [prevScope, setPrevScope] = useState(scope);
  if (scope !== prevScope) {
    setPrevScope(scope);
    setDraft(null);
  }
  const guardRef = useRef<StepperEditGuard>(createStepperEditGuard());
  const editSession = draft?.session ?? null;

  // Clear the active session whenever the unit scope changes or the Stepper unmounts,
  // even if the TextInput never finished mounting in the same batch.
  useLayoutEffect(() => {
    const guard = guardRef.current;
    return () => invalidateStepperEdit(guard);
  }, [scope]);

  // Detach runs during React's commit mutation phase BEFORE host node removal, so a
  // synchronous or queued native `onBlur` fired while the TextInput unmounts sees the
  // invalidated guard and bails out. Depends only on `editSession` (never `draft.text`)
  // so keystrokes never detach/reattach the ref.
  const handleInputRef = useCallback(
    (node: TextInput | null) => {
      if (node) attachStepperEdit(guardRef.current, editSession);
      else invalidateStepperEdit(guardRef.current, editSession);
    },
    [editSession],
  );

  const unit = unitLabel(kind, system);
  const fieldLabel = kind === 'temperature' ? 'Temperature' : 'Amount';
  const display = fmtStepperValue(value, kind, system);

  const startEdit = () => {
    const session = openStepperEdit(guardRef.current, scope);
    setDraft({ text: '', session });
  };

  // The ± buttons are the fast path but a poor one for a 137 ml bottle, so the
  // reading itself is an input: tap it and type the amount in the shown unit.
  // Blank or unparseable text leaves the value alone, matching TimeAdjuster.
  const commit = (raw: string, expected: StepperEditSession) => {
    const res = commitStepperEdit(guardRef.current, expected, raw);
    if (!res.accepted) return;
    setDraft(null);
    if (res.amount != null) onChange(res.amount);
  };

  const btn = {
    width: 54,
    height: 48,
    borderRadius: 12,
    backgroundColor: t.chip,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    cursor: 'pointer' as const,
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        backgroundColor: t.surface,
        borderWidth: 1.5,
        borderColor: draft != null ? color : t.line,
        borderRadius: 16,
        padding: 8,
      }}
    >
      <Tappable
        onPress={onMinus}
        accessibilityRole="button"
        accessibilityLabel={`Decrease ${unit}`}
        style={(s) => [btn, isHovered(s) && { backgroundColor: t.elevated }]}
      >
        <Txt unselectable weight={700} size={26} color={t.text}>
          −
        </Txt>
      </Tappable>
      {draft == null ? (
        <Tappable
          onPress={startEdit}
          accessibilityRole="button"
          accessibilityLabel={`${fieldLabel} ${display} ${unit}. Tap to type`}
          style={{ flex: 1, height: 48, justifyContent: 'center', cursor: 'pointer' }}
        >
          {/* The baseline row needs its own box. Baseline alignment pins the text to
            * the TOP of whatever box it is in, so putting it straight on a
            * full-height tap target rides the number up off the centre line. */}
          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'baseline' }}>
            <Txt unselectable weight={800} size={24} style={{ fontVariant: ['tabular-nums'] }}>
              {display}
            </Txt>
            <Txt unselectable weight={600} size={14} color={t.dim} style={{ marginLeft: 3 }}>
              {unit}
            </Txt>
          </View>
        </Tappable>
      ) : (
        <TextInput
          ref={handleInputRef}
          autoFocus
          value={draft.text}
          onChangeText={(next) => setDraft((d) => (d ? { ...d, text: next } : d))}
          onBlur={() => commit(draft.text, draft.session)}
          onSubmitEditing={() => commit(draft.text, draft.session)}
          placeholder={display}
          placeholderTextColor={t.faint}
          inputMode="decimal"
          keyboardType="decimal-pad"
          returnKeyType="done"
          accessibilityLabel={`${fieldLabel} in ${unit}`}
          style={{
            flex: 1,
            // Without it the web <input>'s intrinsic size wins the row's min-width
            // and shoulders the + button out of the frame.
            minWidth: 0,
            height: 48,
            textAlign: 'center',
            fontSize: 24,
            fontFamily: fontFamily(800),
            fontVariant: ['tabular-nums'],
            color: t.text,
            ...noFocusRing,
          }}
        />
      )}
      <Tappable
        onPress={onPlus}
        accessibilityRole="button"
        accessibilityLabel={`Increase ${unit}`}
        style={(s) => [btn, isHovered(s) && { backgroundColor: t.elevated }]}
      >
        <Txt unselectable weight={700} size={26} color={t.text}>
          +
        </Txt>
      </Tappable>
    </View>
  );
}
