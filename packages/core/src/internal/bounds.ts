import * as Arr from "effect/Array";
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
  Arr.getSomes([
    Option.map(Option.fromUndefinedOr(bounds[inclusive]), (value) => ({ value, exclusive: false })),
    Option.map(Option.fromUndefinedOr(bounds[exclusive]), (value) => ({ value, exclusive: true })),
  ]);

/** The stricter of two lower bounds: the larger value, the exclusive form on a tie. */
const stricterLower = (a: Bound, b: Bound): Bound =>
  a.value > b.value || (a.value === b.value && a.exclusive) ? a : b;

/** The stricter of two upper bounds: the smaller value, the exclusive form on a tie. */
const stricterUpper = (a: Bound, b: Bound): Bound =>
  a.value < b.value || (a.value === b.value && a.exclusive) ? a : b;

/** The strictest of a list of bounds on one side, if the list has any. */
const strictest = (
  bounds: ReadonlyArray<Bound>,
  stricter: (a: Bound, b: Bound) => Bound,
): Option.Option<Bound> =>
  Option.map(Arr.head(bounds), (first) => Arr.reduce(bounds, first, stricter));

/**
 * Intersect bound sets: the stricter bound wins each side, so the result holds
 * at most one key per side and admits exactly the values every input admits.
 */
export const intersectBounds = (...sets: ReadonlyArray<Bounds>): Bounds => {
  const lower = strictest(
    Arr.flatMap(sets, (b) => candidates(b, "minimum", "exclusiveMinimum")),
    stricterLower,
  );
  const upper = strictest(
    Arr.flatMap(sets, (b) => candidates(b, "maximum", "exclusiveMaximum")),
    stricterUpper,
  );
  return {
    ...Option.match(lower, {
      onNone: () => ({}),
      onSome: (b) => (b.exclusive ? { exclusiveMinimum: b.value } : { minimum: b.value }),
    }),
    ...Option.match(upper, {
      onNone: () => ({}),
      onSome: (b) => (b.exclusive ? { exclusiveMaximum: b.value } : { maximum: b.value }),
    }),
  };
};
