import type { MeasurementKind } from '@/types/models';

/**
 * Names the unit of the numbers in Baby Buddy, which stores them bare with no units
 * field. A family records in one system, through Budkin or any other client, so the
 * setting only LABELS what is stored: switching it never converts a value.
 */
export type UnitSystem = 'metric' | 'imperial';

/** Measured amounts entered through the Stepper: liquid volume (bottle/formula feeds,
 *  pumping) or solid food mass (solid feeds). */
export type AmountKind = 'volume' | 'solid';

/** Everything the Stepper can edit. */
export type StepperKind = AmountKind | 'temperature';

/** Temperature, liquid volume, and solid food mass are not growth `MeasurementKind`s
 *  (they ride on an Entry) but carry a unit label the same way, so they join the kind
 *  union here. `'solid'` is distinct from `'weight'` (baby body weight: kg / lb). */
export type UnitKind = MeasurementKind | 'temperature' | AmountKind;

// Pure ratios, metric per imperial.
const LB_PER_KG = 2.2046226;
const CM_PER_IN = 2.54;

export function unitLabel(kind: UnitKind, system: UnitSystem): string {
  if (kind === 'bmi') return '';
  if (system === 'metric') {
    if (kind === 'weight') return 'kg';
    if (kind === 'temperature') return '°C';
    if (kind === 'volume') return 'ml';
    if (kind === 'solid') return 'g';
    return 'cm'; // height, head
  }
  if (kind === 'weight') return 'lb';
  if (kind === 'temperature') return '°F';
  if (kind === 'volume') return 'fl oz';
  if (kind === 'solid') return 'oz';
  return 'in'; // height, head
}

/**
 * Brings data that really is metric, such as the WHO reference curves, into the user's
 * units. Never for a stored value: those are already in the user's units.
 */
export function fromMetric(kind: MeasurementKind, metricValue: number, system: UnitSystem): number {
  if (system === 'metric') return metricValue;
  switch (kind) {
    case 'weight':
      return metricValue * LB_PER_KG;
    case 'height':
    case 'head':
      return metricValue / CM_PER_IN;
    case 'bmi':
      return metricValue; // kg/m² in both systems
  }
}

/**
 * On-screen numbers only. Three decimals keeps a weight recorded to the gram (3.475 kg)
 * and hides the float tails older Budkin versions stored when they converted, such as
 * 103.50725 for 3.5 fl oz.
 */
export function fmtValue(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/**
 * Null for non-numeric input, which the caller treats as "cancel the save".
 *
 * Text unchanged from its display returns the original value untouched, so a no-op edit
 * never rounds away digits the display trims.
 */
export function resolveInput(text: string, original?: number): number | null {
  const v = parseFloat(text.replace(',', '.'));
  if (Number.isNaN(v)) return null;
  if (original != null && text.trim() === fmtValue(original)) return original;
  return v;
}

/** One press of the amount stepper, in the user's units. */
export const AMOUNT_STEP: Record<AmountKind, Record<UnitSystem, number>> = {
  volume: { metric: 10, imperial: 0.5 },
  solid: { metric: 10, imperial: 0.5 },
};

// One press of the temperature stepper, in the user's units: a tenth of a degree,
// which is as fine as a reading on either scale is worth recording.
export const TEMPERATURE_STEP = 0.1;

/**
 * Stepper readout: holds one decimal whenever the active step is fractional (imperial
 * 0.5 fl oz / 0.5 oz, or a temperature's tenth) so 3.0 / 3.5 / 4.0 and 37.3 / 37.4 stay
 * an even column; anything finer, such as a typed 3.25 or 37.45, shows in full.
 */
export function fmtStepperValue(value: number, kind: StepperKind, system: UnitSystem): string {
  const step = kind === 'temperature' ? TEMPERATURE_STEP : AMOUNT_STEP[kind][system];
  const onTenth = Math.abs(Math.round(value * 10) / 10 - value) < 1e-9;
  return !Number.isInteger(step) && onTenth ? value.toFixed(1) : fmtValue(value);
}

/** What a new pumping sheet starts on, in the user's units. */
export const DEFAULT_PUMP_AMOUNT: Record<UnitSystem, number> = { metric: 90, imperial: 3 };

/** What a new temperature sheet starts on, in the user's units. */
export const DEFAULT_TEMPERATURE: Record<UnitSystem, number> = { metric: 37.0, imperial: 98.6 };

// Float slack for testing whether a value already sits on the step grid, so a value a
// hair off a mark (float noise from whichever client wrote it) still moves a whole step
// instead of snapping in place.
const GRID_EPS = 1e-9;

/**
 * Snapping to the grid makes repeated presses land on round numbers even from an
 * off-grid start such as a typed 137 ml or 45 g, and recomputing from the stored value
 * each press keeps float error from accumulating.
 */
function stepOnGrid(value: number, step: number, dir: 1 | -1): number {
  const grid = value / step;
  const next = dir > 0 ? Math.floor(grid + GRID_EPS) + 1 : Math.ceil(grid - GRID_EPS) - 1;
  return Math.max(0, next * step);
}

export function stepAmount(amount: number, dir: 1 | -1, kind: AmountKind, system: UnitSystem): number {
  return stepOnGrid(amount, AMOUNT_STEP[kind][system], dir);
}

/** One press of the temperature stepper. Rounded back to a tenth because 37.3 - 0.1
 *  in floats is 37.199999999999996, which would leak into every later press. */
export function stepTemperature(value: number, dir: 1 | -1): number {
  return Math.round(stepOnGrid(value, TEMPERATURE_STEP, dir) * 10) / 10;
}
