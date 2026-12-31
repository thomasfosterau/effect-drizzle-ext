/**
 * A neutral row predicate: plain data that a JSON:API `Filter.Ast`, a list
 * filter or a query language compiles to, `./Where` renders as SQL, and
 * {@link evaluate} checks in memory with the same three-valued logic. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/core/predicate.md).
 *
 * @module Predicate
 */

import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";

/**
 * The database's own clock, as a comparand: `now()` in SQL, the caller's
 * instant in {@link evaluate}.
 */
export interface Now {
  readonly _tag: "Now";
}

/** The comparand {@link Now} names. */
export const now: Now = { _tag: "Now" };

/** Whether a comparand is {@link now}. */
export const isNow = (value: Comparand): value is Now => Predicate.isTagged(value, "Now");

/** A literal a column is compared with. `NULL` is never one: {@link isNull} names it. */
export type Value = string | number | bigint | boolean | Date;

/** A comparand: a literal, or {@link now}. */
export type Comparand = Value | Now;

/** The six comparison operators, named as JSON:API's filter core names them. */
export type CompareOperator = "eq" | "ne" | "lt" | "lte" | "gt" | "gte";

/**
 * The largest literal set {@link isIn} / {@link notIn} accept; a longer one
 * is {@link unknown}, so a request can't grow a statement without bound.
 */
export const MAX_SET_VALUES = 1000;

/** Every row. */
export interface Always {
  readonly _tag: "Always";
}

/** No row. */
export interface Never {
  readonly _tag: "Never";
}

/**
 * SQL's unknown (`NULL`): no row, and still no row under {@link not}. What a
 * node over a column the target lacks, or an unorderable comparand, becomes.
 */
export interface Unknown {
  readonly _tag: "Unknown";
}

/** `column <op> value`. A `NULL` column is unknown. */
export interface Compare {
  readonly _tag: "Compare";
  readonly op: CompareOperator;
  readonly column: string;
  readonly value: Comparand;
}

/** `column IN (…values)` over a non-empty literal list. */
export interface In {
  readonly _tag: "In";
  readonly column: string;
  readonly values: Array.NonEmptyReadonlyArray<Value>;
}

/** `column NOT IN (…values)` over a non-empty literal list. A `NULL` column is unknown. */
export interface NotIn {
  readonly _tag: "NotIn";
  readonly column: string;
  readonly values: Array.NonEmptyReadonlyArray<Value>;
}

/**
 * Membership of a set the caller builds (a SQL subquery, a follower list), a
 * value of `Set`. Two-valued, unlike {@link NotIn}: `negated` is the exact
 * complement, so a `NULL` column is outside the set.
 */
export interface InSet<Set> {
  readonly _tag: "InSet";
  readonly column: string;
  readonly set: Set;
  readonly negated: boolean;
}

/** `column IS NULL`. */
export interface IsNull {
  readonly _tag: "IsNull";
  readonly column: string;
}

/** Every member; no members is {@link Always}. */
export interface And<Set> {
  readonly _tag: "And";
  readonly members: ReadonlyArray<FilterPredicate<Set>>;
}

/** Any member; no members is {@link Never}. */
export interface Or<Set> {
  readonly _tag: "Or";
  readonly members: ReadonlyArray<FilterPredicate<Set>>;
}

/** The complement, in three-valued logic: `not(unknown)` is unknown. */
export interface Not<Set> {
  readonly _tag: "Not";
  readonly member: FilterPredicate<Set>;
}

type FilterPredicate<Set = never> =
  | Always
  | Never
  | Unknown
  | Compare
  | In
  | NotIn
  | InSet<Set>
  | IsNull
  | And<Set>
  | Or<Set>
  | Not<Set>;

export type {
  /**
   * A predicate over named columns. `Set` is what an {@link InSet} node carries:
   * a Drizzle subquery for `./Where`, a membership test for {@link evaluate},
   * `never` where there is none.
   */
  FilterPredicate as Predicate,
};

/** Every row. */
export const always: Always = { _tag: "Always" };

/** No row. */
export const never: Never = { _tag: "Never" };

/** SQL's unknown: no row, negated or not. */
export const unknown: Unknown = { _tag: "Unknown" };

/** `NaN`, or an invalid `Date`: a comparand with no place in any order. */
export const isUnorderable = (value: Comparand): boolean =>
  (Predicate.isNumber(value) && Number.isNaN(value)) ||
  (Predicate.isDate(value) && Number.isNaN(value.getTime()));

const compareWith =
  (op: CompareOperator) =>
  (column: string, value: Comparand): Compare | Unknown =>
    isUnorderable(value) ? unknown : { _tag: "Compare", op, column, value };

/** `column = value`. */
export const eq = compareWith("eq");
/** `column <> value`. */
export const ne = compareWith("ne");
/** `column < value`. */
export const lt = compareWith("lt");
/** `column <= value`. */
export const lte = compareWith("lte");
/** `column > value`. */
export const gt = compareWith("gt");
/** `column >= value`. */
export const gte = compareWith("gte");

const boundedSet = (values: ReadonlyArray<Value>): Option.Option<ReadonlyArray<Value>> =>
  values.length > MAX_SET_VALUES || Array.some(values, isUnorderable)
    ? Option.none()
    : Option.some(values);

/**
 * `column IN (…values)`. No values is {@link never}; more than
 * {@link MAX_SET_VALUES}, or one unorderable, is {@link unknown}.
 */
export const isIn = (column: string, values: ReadonlyArray<Value>): In | Never | Unknown =>
  Option.match(boundedSet(values), {
    onNone: () => unknown,
    onSome: (bounded) =>
      Array.isReadonlyArrayNonEmpty(bounded) ? { _tag: "In", column, values: bounded } : never,
  });

/**
 * `column NOT IN (…values)`. No values is {@link always} (every row, a `NULL`
 * column included); more than {@link MAX_SET_VALUES}, or one unorderable, is
 * {@link unknown}.
 */
export const notIn = (column: string, values: ReadonlyArray<Value>): NotIn | Always | Unknown =>
  Option.match(boundedSet(values), {
    onNone: () => unknown,
    onSome: (bounded) =>
      Array.isReadonlyArrayNonEmpty(bounded) ? { _tag: "NotIn", column, values: bounded } : always,
  });

/** `column` is a member of `set`. */
export const inSet = <Set>(column: string, set: Set): InSet<Set> => ({
  _tag: "InSet",
  column,
  set,
  negated: false,
});

/** `column` is not a member of `set`, a `NULL` column included. */
export const notInSet = <Set>(column: string, set: Set): InSet<Set> => ({
  _tag: "InSet",
  column,
  set,
  negated: true,
});

/** `column IS NULL`. */
export const isNull = (column: string): IsNull => ({ _tag: "IsNull", column });

/** The column {@link locale} reads. */
export const LOCALE_COLUMN = "locale";

/**
 * The row's `locale` column is one of `locales`: a keyed fact view's language
 * filter. Over a target with no `locale` column it is {@link unknown}.
 */
export const locale = (locales: ReadonlyArray<string>): In | Never | Unknown =>
  isIn(LOCALE_COLUMN, locales);

/**
 * Every member, flattened and simplified: a {@link never} member makes the
 * whole {@link never}, {@link always} members drop out, one member stands
 * alone and none is {@link always}.
 */
export const and = <Set = never>(
  ...members: ReadonlyArray<FilterPredicate<Set>>
): FilterPredicate<Set> => {
  const flat = Array.flatMap(members, (member) =>
    Predicate.isTagged(member, "And") ? member.members : [member],
  );
  if (Array.some(flat, Predicate.isTagged("Never"))) return never;
  return collapse(
    Array.filter(flat, Predicate.not(Predicate.isTagged("Always"))),
    always,
    (parts) => ({
      _tag: "And",
      members: parts,
    }),
  );
};

/**
 * Any member, flattened and simplified: an {@link always} member makes the
 * whole {@link always}, {@link never} members drop out, one member stands
 * alone and none is {@link never}.
 */
export const or = <Set = never>(
  ...members: ReadonlyArray<FilterPredicate<Set>>
): FilterPredicate<Set> => {
  const flat = Array.flatMap(members, (member) =>
    Predicate.isTagged(member, "Or") ? member.members : [member],
  );
  if (Array.some(flat, Predicate.isTagged("Always"))) return always;
  return collapse(
    Array.filter(flat, Predicate.not(Predicate.isTagged("Never"))),
    never,
    (parts) => ({
      _tag: "Or",
      members: parts,
    }),
  );
};

/** The complement: swaps {@link always} and {@link never}, unwraps a double negation, keeps {@link unknown}. */
export const not = <Set = never>(member: FilterPredicate<Set>): FilterPredicate<Set> =>
  Match.value(member).pipe(
    Match.tag("Always", (): FilterPredicate<Set> => never),
    Match.tag("Never", (): FilterPredicate<Set> => always),
    Match.tag("Unknown", (): FilterPredicate<Set> => unknown),
    Match.tag("Not", (match) => match.member),
    Match.orElse((match): FilterPredicate<Set> => ({ _tag: "Not", member: match })),
  );

const collapse = <Set>(
  parts: ReadonlyArray<FilterPredicate<Set>>,
  identity: FilterPredicate<Set>,
  combine: (parts: Array.NonEmptyReadonlyArray<FilterPredicate<Set>>) => FilterPredicate<Set>,
): FilterPredicate<Set> =>
  Array.match(parts, {
    onEmpty: () => identity,
    onNonEmpty: (nonEmpty) =>
      Array.isReadonlyArrayNonEmpty(Array.tailNonEmpty(nonEmpty))
        ? combine(nonEmpty)
        : Array.headNonEmpty(nonEmpty),
  });

/** Every column a predicate names, once each, in first-seen order. */
export const columns = <Set>(predicate: FilterPredicate<Set>): ReadonlyArray<string> => {
  const walk = (filterPredicate: FilterPredicate<Set>): ReadonlyArray<string> =>
    Match.value(filterPredicate).pipe(
      Match.tags({
        And: ({ members }) => Array.flatMap(members, walk),
        Or: ({ members }) => Array.flatMap(members, walk),
        Not: ({ member }) => walk(member),
        Compare: ({ column }) => [column],
        In: ({ column }) => [column],
        NotIn: ({ column }) => [column],
        InSet: ({ column }) => [column],
        IsNull: ({ column }) => [column],
      }),
      Match.orElse(() => []),
    );
  return Array.dedupe(walk(predicate));
};

/** Replace every {@link InSet}'s set. */
export const mapSets = <A, B>(
  predicate: FilterPredicate<A>,
  transform: (set: A) => B,
): FilterPredicate<B> =>
  Match.value(predicate).pipe(
    Match.tags({
      InSet: (node): FilterPredicate<B> => ({ ...node, set: transform(node.set) }),
      And: ({ members }): FilterPredicate<B> => ({
        _tag: "And",
        members: Array.map(members, (member) => mapSets(member, transform)),
      }),
      Or: ({ members }): FilterPredicate<B> => ({
        _tag: "Or",
        members: Array.map(members, (member) => mapSets(member, transform)),
      }),
      Not: ({ member }): FilterPredicate<B> => ({
        _tag: "Not",
        member: mapSets(member, transform),
      }),
    }),
    Match.orElse((node): FilterPredicate<B> => node),
  );

// ── In memory ─────────────────────────

/** A row {@link evaluate} reads, as Drizzle selects one: column name → value, `null` for SQL `NULL`. */
export type Row = { readonly [column: string]: Value | null };

/** What {@link evaluate} needs beyond the row. */
export interface EvaluateContext<Set> {
  /** The instant {@link now} stands for. */
  readonly now: Date;
  /** Membership of an {@link InSet}'s set. */
  readonly member: (set: Set, value: Value) => boolean;
}

/** Kleene's three values: `some(true)`, `some(false)`, and unknown as `none`. */
type Truth = Option.Option<boolean>;

const unknownTruth: Truth = Option.none();

const kleeneAnd = (values: ReadonlyArray<Truth>): Truth =>
  Array.some(values, (value) => Option.contains(value, false))
    ? Option.some(false)
    : Array.some(values, Option.isNone)
      ? unknownTruth
      : Option.some(true);

const kleeneOr = (values: ReadonlyArray<Truth>): Truth =>
  Array.some(values, (value) => Option.contains(value, true))
    ? Option.some(true)
    : Array.some(values, Option.isNone)
      ? unknownTruth
      : Option.some(false);

/** A value's place in an order: strings by code point, instants by time, everything else as is. */
const orderKey = (value: Value): string | number | bigint | boolean =>
  Predicate.isDate(value) ? value.getTime() : value;

const codePoints = (text: string): ReadonlyArray<number> =>
  Array.map(globalThis.Array.from(text), (char) => char.codePointAt(0) ?? 0);

const byCodePoint = (first: string, second: string): number => {
  const left = codePoints(first);
  const right = codePoints(second);
  return Option.getOrElse(
    Array.findFirst(
      Array.zipWith(left, right, (xValue, yValue) => xValue - yValue),
      (delta) => delta !== 0,
    ),
    () => left.length - right.length,
  );
};

/** `a` against `b`, or none when they are not of one type. */
const compareValues = (left: Value, right: Value): Option.Option<number> => {
  const firstOrderKeyResult = orderKey(left);
  const secondOrderKeyResult = orderKey(right);
  if (Predicate.isString(firstOrderKeyResult) && Predicate.isString(secondOrderKeyResult))
    return Option.some(byCodePoint(firstOrderKeyResult, secondOrderKeyResult));
  if (
    (Predicate.isNumber(firstOrderKeyResult) || Predicate.isBigInt(firstOrderKeyResult)) &&
    (Predicate.isNumber(secondOrderKeyResult) || Predicate.isBigInt(secondOrderKeyResult))
  ) {
    return Option.some(
      firstOrderKeyResult < secondOrderKeyResult
        ? -1
        : firstOrderKeyResult > secondOrderKeyResult
          ? 1
          : 0,
    );
  }
  if (Predicate.isBoolean(firstOrderKeyResult) && Predicate.isBoolean(secondOrderKeyResult))
    return Option.some(Number(firstOrderKeyResult) - Number(secondOrderKeyResult));
  return Option.none();
};

const holds = (op: CompareOperator, order: number): boolean =>
  Match.value(op).pipe(
    Match.when("eq", () => order === 0),
    Match.when("ne", () => order !== 0),
    Match.when("lt", () => order < 0),
    Match.when("lte", () => order <= 0),
    Match.when("gt", () => order > 0),
    Match.when("gte", () => order >= 0),
    Match.exhaustive,
  );

/**
 * Whether `row` satisfies `predicate`, as `./Where`'s SQL decides it: SQL's
 * three-valued logic, a `NULL` or absent column unknown in every comparison,
 * strings by code point, and only a `true` result keeping the row.
 * A comparison across types (a string column against a number) is unknown.
 */
export const evaluate = <Set>(
  predicate: FilterPredicate<Set>,
  row: Row,
  context: EvaluateContext<Set>,
): boolean => Option.contains(truth(predicate, row, context), true);

const within = (value: Value, values: ReadonlyArray<Value>): boolean =>
  Array.some(values, (innerValue) => Option.contains(compareValues(value, innerValue), 0));

const truth = <Set>(
  predicate: FilterPredicate<Set>,
  row: Row,
  context: EvaluateContext<Set>,
): Truth => {
  const cell = (column: string): Option.Option<Value> =>
    Option.flatMap(Record.get(row, column), Option.fromNullOr);
  return Match.value(predicate).pipe(
    Match.tagsExhaustive({
      Always: (): Truth => Option.some(true),
      Never: (): Truth => Option.some(false),
      Unknown: (): Truth => unknownTruth,
      Compare: ({ op, column, value }) =>
        Option.flatMap(cell(column), (innerValue) =>
          Option.map(compareValues(innerValue, isNow(value) ? context.now : value), (order) =>
            holds(op, order),
          ),
        ),
      In: ({ column, values }) => Option.map(cell(column), (value) => within(value, values)),
      NotIn: ({ column, values }) => Option.map(cell(column), (value) => !within(value, values)),
      InSet: ({ column, set, negated }) =>
        Option.match(cell(column), {
          onNone: (): Truth => (negated ? Option.some(true) : unknownTruth),
          onSome: (value) => Option.some(context.member(set, value) !== negated),
        }),
      IsNull: ({ column }) => Option.some(Option.isNone(cell(column))),
      And: ({ members }) => kleeneAnd(Array.map(members, (member) => truth(member, row, context))),
      Or: ({ members }) => kleeneOr(Array.map(members, (member) => truth(member, row, context))),
      Not: ({ member }) => Option.map(truth(member, row, context), (inner) => !inner),
    }),
  );
};
