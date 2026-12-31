/**
 * A `./Predicate` rendered as a Drizzle `WHERE` over a table's or view's
 * columns, failing closed on a column the target lacks. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/core/predicate.md).
 *
 * @module Where
 */

import {
  and,
  eq,
  gt,
  gte,
  inArray,
  is,
  lt,
  lte,
  ne,
  notInArray,
  or,
  SQL,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import type {
  Comparand,
  CompareOperator,
  Predicate as FilterPredicate,
  Value,
} from "./Predicate.ts";
import { isNow } from "./Predicate.ts";
import { codePoint, isStringColumn, isUuidColumn, type ReadColumn } from "./internal/columns.ts";

/**
 * A column a predicate reads: a Drizzle column, or an aliased expression a
 * view projects.
 */
export type WhereColumn = ReadColumn;

/** The columns a predicate renders over, by the name its nodes use. */
export type WhereColumns = { readonly [column: string]: WhereColumn };

/**
 * The operand an equality or set test reads: a `uuid` column as its text, so
 * a value that is no UUID compares unequal instead of failing the query.
 */
const operand = (column: WhereColumn): WhereColumn | SQL =>
  isUuidColumn(column) ? sql`(${column})::text` : column;

const operators = {
  eq: "=",
  ne: "<>",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
} as const satisfies { readonly [K in CompareOperator]: string };

const drizzleOperators = { eq, ne, lt, lte, gt, gte } as const;

/** `col <op> value`: a string by code point, anything else through the column's own encoding. */
const compare = (op: CompareOperator, column: WhereColumn, value: Comparand): SQL => {
  const operator = sql.raw(operators[op]);
  if (isNow(value)) return sql`${column} ${operator} now()`;
  if (Predicate.isString(value)) {
    return op === "eq" || op === "ne"
      ? sql`${operand(column)} ${operator} ${value}`
      : sql`${codePoint(column)} ${operator} ${value}`;
  }
  if (Predicate.isNumber(value) && !Number.isFinite(value)) {
    return sql`${column} ${operator} ${sql.raw(value > 0 ? "'Infinity'" : "'-Infinity'")}::float8`;
  }
  const binary: typeof eq = drizzleOperators[op];
  return is(column, SQL.Aliased) ? binary(column, value) : binary(column, value);
};

const inList = (column: WhereColumn, values: ReadonlyArray<Value>, negate: boolean): SQL => {
  const left = operand(column);
  const list = [...values];
  if (is(left, SQL)) return negate ? notInArray(left, list) : inArray(left, list);
  if (is(left, SQL.Aliased)) return negate ? notInArray(left, list) : inArray(left, list);
  return negate ? notInArray(left, list) : inArray(left, list);
};

/**
 * Render `predicate` over `columns` as a `WHERE` condition, or none for
 * `always` (`Option.getOrUndefined` is what Drizzle's `.where` takes).
 *
 * - A node over a column `columns` lacks renders as `NULL` (unknown), so it
 *   admits no row, negated or not: the target fails closed.
 * - Strings order by code point (`col::text COLLATE "C"`); a `uuid` column
 *   compares as text for equality and lists, so a malformed id matches nothing.
 * - `inSet` is `col IN (<subquery>)`; its negation is the exact complement,
 *   `(col IS NULL OR col NOT IN (<subquery>))`.
 * - `now` is the database's `now()`.
 *
 * @example
 * ```ts
 * import { strictEqual } from "node:assert";
 * import * as Predicate from "@thomasfosterau/effect-drizzle-ext/Predicate";
 * import * as Where from "@thomasfosterau/effect-drizzle-ext/Where";
 * import { getColumns } from "drizzle-orm";
 * import { PgDialect, pgTable, text } from "drizzle-orm/pg-core";
 * import * as Option from "effect/Option";
 *
 * const posts = pgTable("posts", { visibility: text("visibility"), ownerId: text("owner_id") });
 * const where = Where.render(
 *   Predicate.and(Predicate.eq("visibility", "public"), Predicate.eq("ownerId", "u-1")),
 *   getColumns(posts),
 * );
 * const query = new PgDialect().sqlToQuery(Option.getOrThrow(where));
 * strictEqual(query.sql, '(("posts"."visibility" = $1) and ("posts"."owner_id" = $2))');
 * ```
 */
export const render = (
  predicate: FilterPredicate<SQLWrapper>,
  columns: WhereColumns,
): Option.Option<SQL> =>
  Predicate.isTagged(predicate, "Always") ? Option.none() : Option.some(node(predicate, columns));

const node = (predicate: FilterPredicate<SQLWrapper>, columns: WhereColumns): SQL => {
  const withColumn = (name: string, transform: (column: WhereColumn) => SQL): SQL =>
    Option.match(Record.get(columns, name), { onNone: () => sql`NULL`, onSome: transform });
  return Match.value(predicate).pipe(
    Match.tagsExhaustive({
      Always: () => sql`true`,
      Never: () => sql`false`,
      Unknown: () => sql`NULL`,
      Compare: ({ op, column, value }) =>
        withColumn(column, (readColumn) => compare(op, readColumn, value)),
      In: ({ column, values }) =>
        withColumn(column, (readColumn) => inList(readColumn, values, false)),
      NotIn: ({ column, values }) =>
        withColumn(column, (readColumn) => inList(readColumn, values, true)),
      InSet: ({ column, set, negated }) =>
        withColumn(column, (readColumn) =>
          negated
            ? sql`(${readColumn} IS NULL OR ${readColumn} NOT IN (${set}))`
            : sql`${readColumn} IN (${set})`,
        ),
      IsNull: ({ column }) => withColumn(column, (readColumn) => sql`${readColumn} IS NULL`),
      And: ({ members }) =>
        Option.getOrElse(
          Option.fromUndefinedOr(and(...Array.map(members, (member) => node(member, columns)))),
          () => sql`true`,
        ),
      Or: ({ members }) =>
        Option.getOrElse(
          Option.fromUndefinedOr(or(...Array.map(members, (member) => node(member, columns)))),
          () => sql`false`,
        ),
      Not: ({ member }) => sql`(not ${node(member, columns)})`,
    }),
  );
};

/**
 * A column's code-point sort key when it decodes to a string, none otherwise:
 * the `ORDER BY` / `DISTINCT` form that agrees with how {@link render}
 * compares strings.
 */
export const codePointKey = (column: WhereColumn): Option.Option<SQL> =>
  isStringColumn(column) ? Option.some(codePoint(column)) : Option.none();
