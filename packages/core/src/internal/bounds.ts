import * as Array from "effect/Array";
import * as Option from "effect/Option";

/** The JSON-Schema numeric bound vocabulary, one optional key per side and form. */
export interface Bounds {
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
}

interface Bound {
  readonly value: number;
  readonly exclusive: boolean;
}

/** The bounds a set holds on one side, by its inclusive and exclusive keys. */
const candidates = (
  bounds: Bounds,
  inclusive: "minimum" | "maximum",
  exclusive: "exclusiveMinimum" | "exclusiveMaximum",
): ReadonlyArray<Bound> =>
  Array.getSomes([
    Option.map(Option.fromUndefinedOr(bounds[inclusive]), (value) => ({ value, exclusive: false })),
    Option.map(Option.fromUndefinedOr(bounds[exclusive]), (value) => ({ value, exclusive: true })),
  ]);

/** The stricter of two lower bounds: the larger value, the exclusive form on a tie. */
const stricterLower = (left: Bound, right: Bound): Bound =>
  left.value > right.value || (left.value === right.value && left.exclusive) ? left : right;

/** The stricter of two upper bounds: the smaller value, the exclusive form on a tie. */
const stricterUpper = (left: Bound, right: Bound): Bound =>
  left.value < right.value || (left.value === right.value && left.exclusive) ? left : right;

/** The strictest of a list of bounds on one side, if the list has any. */
const strictest = (
  bounds: ReadonlyArray<Bound>,
  stricter: (a: Bound, b: Bound) => Bound,
): Option.Option<Bound> =>
  Option.map(Array.head(bounds), (first) => Array.reduce(bounds, first, stricter));

/**
 * Intersect bound sets: the stricter bound wins each side, so the result holds
 * at most one key per side and admits exactly the values every input admits.
 */
export const intersectBounds = (...sets: ReadonlyArray<Bounds>): Bounds => {
  const lower = strictest(
    Array.flatMap(sets, (set) => candidates(set, "minimum", "exclusiveMinimum")),
    stricterLower,
  );
  const upper = strictest(
    Array.flatMap(sets, (set) => candidates(set, "maximum", "exclusiveMaximum")),
    stricterUpper,
  );
  return {
    ...Option.match(lower, {
      onNone: () => ({}),
      onSome: (bound) =>
        bound.exclusive ? { exclusiveMinimum: bound.value } : { minimum: bound.value },
    }),
    ...Option.match(upper, {
      onNone: () => ({}),
      onSome: (bound) =>
        bound.exclusive ? { exclusiveMaximum: bound.value } : { maximum: bound.value },
    }),
  };
};
