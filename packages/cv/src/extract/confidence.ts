/**
 * The confidence scale of the deterministic CV extraction. A confidence is a heuristic in 0..1 that
 * says how many independent signals agreed, not a probability.
 */
export const CONFIDENCE = {
  /** A pattern-validated value found where it belongs (an email address in the contact block). */
  certain: 0.95,
  /** A value in its own labelled section, in the expected shape. */
  high: 0.9,
  /** A value found by position and shape, with one supporting signal. */
  good: 0.8,
  /** A plausible value with one signal missing. */
  medium: 0.65,
  /** A value recovered by a fallback rule (an unknown skill token, a value outside its section). */
  low: 0.5,
  /** A guess the candidate should look at first. */
  weak: 0.35,
} as const;

export type ConfidenceLevel = keyof typeof CONFIDENCE;

/** Keeps a computed confidence inside 0..1, rounded to two decimals. */
export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}
