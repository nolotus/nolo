import { asOptionalPositiveFiniteNumber } from "core/optionalPositiveNumber";

/**
 * Coerce unknown numeric input into a non-negative finite number (`>= 0`).
 * Returns `value` when it is a finite number strictly greater than `0`,
 * otherwise returns `+0` (normalizing `0`, `-0`, negatives, `NaN`,
 * `±Infinity`, `undefined`, and non-numbers).
 */
export const safeNonNegativeFinite = (value: unknown): number =>
  asOptionalPositiveFiniteNumber(value) ?? 0;
