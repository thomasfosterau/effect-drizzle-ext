/**
 * An effect-ext `Query` compiled to Drizzle SQL: its filter as a `WHERE`, its
 * sort as an `ORDER BY`, its window as `LIMIT` / `OFFSET`, with `Exists` as a
 * correlated subquery and joined nested paths as correlated scalar subqueries.
 * See the [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/core/compile.md).
 *
 * @module Compile
 */

import {
  Column,
  getColumnTable,
  getTableAsAliasSQL,
  is,
  isTableAlias,
  SQL,
  sql,
  Table,
  type View,
} from "drizzle-orm";
import * as Query from "@thomasfosterau/effect-ext/Query";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  codePoint,
  decoderOf,
  isStringColumn,
  isUuidColumn,
  type ReadColumn,
} from "./internal/columns.ts";

/**
 * A nested struct whose fields live in another table, one row per record: a
 * path `<name>.<field>` reads `<field>` of the row `on` correlates, or none
 * when there is no such row.
 */
export interface Nested {
  readonly _tag: "Nested";
  /** The table, view or alias the struct's row is read from. */
  readonly from: From;
  /** The condition correlating that row to the outer one. */
  readonly on: SQL;
  /** The struct's own fields. */
  readonly target: Target;
}

/**
 * What a nested struct or relationship reads from: a table, a view, an alias,
 * or SQL such as a join.
 */
export type From = Table | View | SQL;

/**
 * A field a query reads: a column of the row, or a {@link Nested} struct.
 */
export type Field = ReadColumn | Nested;

/**
 * A relationship an `Exists` follows: the related rows are those of `from`
 * that `on` correlates to the outer row, read through `target`.
 */
export interface Relationship {
  /** The related table, view or alias; alias it when it is the outer table too. */
  readonly from: From;
  /** The condition correlating a related row to the outer one. */
  readonly on: SQL;
  /** The related records' fields and relationships. */
  readonly target: Target;
}

/**
 * What a query compiles over: each field path (dotted paths included, for a
 * nested struct flattened into columns) and each relationship by name.
 * `relationships` is a thunk, so two targets can name each other.
 */
export interface Target {
  readonly fields: { readonly [path: string]: Field };
  readonly relationships?: () => { readonly [name: string]: Relationship };
}

/**
 * A field path or relationship name the target doesn't have, a path that names
 * a whole nested struct where a value is needed, a value no column holds, or a
 * filter this module has no SQL for (`Query`'s `relates` and `asAt`).
 */
export class CompileError extends Schema.TaggedError<CompileError>()("CompileError", {
  reason: Schema.Literals([
    "UnknownField",
    "UnknownRelationship",
    "NotAValue",
    "UnsupportedValue",
    "UnsupportedFilter",
  ]),
  path: Schema.String,
}) {
  override get message(): string {
    return `${this.reason}: ${this.path}`;
  }
}

/**
 * A compiled query: what a Drizzle select's `.where`, `.orderBy`, `.limit` and
 * `.offset` take (`Option.getOrUndefined` for the first and third).
 */
export interface Compiled {
  readonly where: Option.Option<SQL>;
  readonly orderBy: ReadonlyArray<SQL>;
  readonly limit: Option.Option<number>;
  readonly offset: number;
}

/**
 * Where a page starts: the values, by field path, of the last row of the page
 * before it, for each sort field and each `tiebreak` field. {@link cursor}
 * reads one off a record.
 */
export type Cursor = { readonly [path: string]: Option.Option<Value> };

/** A value a query compares or a cursor holds: what `Query` orders. */
export type Value = Query.Ordered;

/** A value as the driver takes it. */
export type Bound = string | number | bigint | boolean | Date;

/**
 * Options for {@link compile}.
 */
export interface Options {
  /**
   * Field paths appended to the order, ascending, so it is total: a primary
   * key, typically `["id"]`. A page boundary needs one.
   */
  readonly tiebreak?: ReadonlyArray<string>;
  /** Keyset pagination: keep only the rows after this one in the order. */
  readonly after?: Cursor;
  /**
   * A value as the driver takes it. The default turns a `DateTime` into a
   * `Date` and leaves the rest to the column's own encoding.
   */
  readonly encode?: (value: Value) => Bound;
  /**
   * Field paths the caller guarantees never read `NULL`, such as a view's key.
   * A base table's own `NOT NULL` columns count already; a view's or a table
   * alias's don't, since a left join can null a column its table declares
   * `NOT NULL`. A key
   * that is never `NULL` sorts without a `NULLS` clause, so a plain index
   * serves it.
   */
  readonly notNull?: ReadonlyArray<string>;
}

const defaultEncode = (value: Value): Bound =>
  DateTime.isDateTime(value) ? DateTime.toDateUtc(value) : value;

const isValue: Predicate.Refinement<Query.Compare["value"], Value> = Predicate.or(
  Predicate.or(
    Predicate.or(Predicate.isNumber, Predicate.isString),
    Predicate.or(Predicate.isBigInt, Predicate.isBoolean),
  ),
  DateTime.isDateTime,
);

/** A field path resolved to the expression it reads and the column that types it. */
interface Operand {
  readonly expression: SQL | ReadColumn;
  readonly column: ReadColumn;
}

const fail = (reason: CompileError["reason"], path: string) =>
  Result.fail(new CompileError({ reason, path }));

/** A `FROM` item: an aliased table as `"table" "alias"`, anything else as it renders. */
const fromSql = (from: From): SQL =>
  is(from, Table) ? new SQL(getTableAsAliasSQL(from)) : sql`${from}`;

/** `(SELECT <inner> FROM <from> WHERE <on>)`: a nested struct's field, or `NULL` without a row. */
const scalar = (nested: Nested, inner: Operand): Operand => ({
  expression: sql`(select ${inner.expression} from ${fromSql(nested.from)} where ${nested.on})`,
  column: inner.column,
});

const resolve = (target: Target, path: string): Result.Result<Operand, CompileError> => {
  const field = Record.get(target.fields, path);
  if (Option.isSome(field)) {
    return Predicate.isTagged(field.value, "Nested")
      ? fail("NotAValue", path)
      : Result.succeed({ expression: field.value, column: field.value });
  }
  const segments = path.split(".");
  const prefixes = Array.filterMap(segments, (_, index) => {
    const difference = segments.length - 1 - index;
    return difference > 0 ? Result.succeed(difference) : Result.failVoid;
  });
  const prefix = Array.findFirst(prefixes, (count) => {
    const head = Record.get(target.fields, segments.slice(0, count).join("."));
    return Option.isSome(head) && Predicate.isTagged(head.value, "Nested");
  });
  return Option.match(prefix, {
    onNone: () => fail("UnknownField", path),
    onSome: (count) => {
      const nested = target.fields[segments.slice(0, count).join(".")];
      if (nested === undefined || !Predicate.isTagged(nested, "Nested"))
        return fail("UnknownField", path);
      return Result.mapError(
        Result.map(resolve(nested.target, segments.slice(count).join(".")), (inner) =>
          scalar(nested, inner),
        ),
        () => new CompileError({ reason: "UnknownField", path }),
      );
    },
  });
};

const relationshipOf = (target: Target, name: string): Result.Result<Relationship, CompileError> =>
  Option.match(
    Option.flatMap(Option.fromUndefinedOr(target.relationships), (all) => Record.get(all(), name)),
    { onNone: () => fail("UnknownRelationship", name), onSome: Result.succeed },
  );

/** A value bound as a parameter, through the column's own encoding where it has one. */
type Encode = (value: Value) => Bound;

const bind = (operand: Operand, value: Value, encode: Encode): SQL => {
  const encoded = encode(value);
  return Option.match(decoderOf(operand.column), {
    onNone: () => sql`${encoded}`,
    onSome: (column) => (is(column, Column) ? sql`${sql.param(encoded, column)}` : sql`${encoded}`),
  });
};

const comparators = {
  eq: "=",
  ne: "<>",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
} as const satisfies { readonly [K in Query.CompareOp]: string };

/** The form an equality or set test reads: a `uuid` as its text, so a malformed id matches nothing. */
const equalityForm = (operand: Operand): SQL =>
  isUuidColumn(operand.column) ? sql`(${operand.expression})::text` : sql`${operand.expression}`;

/** The form an ordering reads: a string by code point, as `Order.String` compares. */
const orderForm = (operand: Operand): SQL =>
  isStringColumn(operand.column) ? codePoint(operand.expression) : sql`${operand.expression}`;

const compareSql = (operand: Operand, op: Query.CompareOp, value: Value, encode: Encode): SQL => {
  const operator = sql.raw(comparators[op]);
  if (op === "eq" || op === "ne") {
    return isUuidColumn(operand.column)
      ? sql`${equalityForm(operand)} ${operator} ${encode(value)}`
      : sql`${operand.expression} ${operator} ${bind(operand, value, encode)}`;
  }
  return isStringColumn(operand.column)
    ? sql`${orderForm(operand)} ${operator} ${encode(value)}`
    : sql`${operand.expression} ${operator} ${bind(operand, value, encode)}`;
};

const inSql = (operand: Operand, values: ReadonlyArray<Value>, encode: Encode): SQL =>
  Array.match(values, {
    onEmpty: () => sql`false`,
    onNonEmpty: (list) =>
      isUuidColumn(operand.column)
        ? sql`${equalityForm(operand)} in (${sql.join(
            Array.map(list, (value) => sql`${encode(value)}`),
            sql`, `,
          )})`
        : sql`${operand.expression} in (${sql.join(
            Array.map(list, (value) => bind(operand, value, encode)),
            sql`, `,
          )})`,
  });

const textSql = (operand: Operand, op: Query.TextOp, value: string): SQL => {
  const text = sql`(${operand.expression})::text`;
  return Match.value(op).pipe(
    Match.when("contains", () => sql`strpos(${text}, ${value}) > 0`),
    Match.when("startsWith", () => sql`starts_with(${text}, ${value})`),
    Match.when("endsWith", () => sql`right(${text}, char_length(${value})) = ${value}`),
    Match.exhaustive,
  );
};

interface Context {
  readonly target: Target;
  readonly encode: Encode;
}

/**
 * A leaf's two-valued form: kept as is where it holds (SQL's `NULL` is false
 * in a `WHERE`), and `IS NOT TRUE` where it is negated, so a `None` field
 * fails a test and passes its negation, as in `Query.run`.
 */
const leaf = (condition: SQL, positive: boolean): SQL =>
  positive ? condition : sql`(${condition}) is not true`;

/** The filter with every `Not` pushed to the leaves, so each leaf knows its polarity. */
const filterSql = (
  expr: Query.Expr,
  context: Context,
  positive: boolean,
): Result.Result<SQL, CompileError> => {
  const withOperand = (path: string, transform: (operand: Operand) => SQL) =>
    Result.map(resolve(context.target, path), transform);
  const junction = (filters: ReadonlyArray<Query.Expr>, conjunction: boolean) =>
    Result.map(
      Result.all(Array.map(filters, (filter) => filterSql(filter, context, positive))),
      (members) =>
        Array.match(members, {
          onEmpty: () => (conjunction ? sql`true` : sql`false`),
          onNonEmpty: (all) => sql`(${sql.join(all, conjunction ? sql` and ` : sql` or `)})`,
        }),
    );
  return Match.value(expr).pipe(
    Match.tags({
      All: () => Result.succeed(positive ? sql`true` : sql`false`),
      Compare: ({ field, op, value }) =>
        isValue(value)
          ? withOperand(field, (operand) =>
              leaf(compareSql(operand, op, value, context.encode), positive),
            )
          : fail("UnsupportedValue", field),
      In: ({ field, values }) =>
        Array.every(values, isValue)
          ? withOperand(field, (operand) => leaf(inSql(operand, values, context.encode), positive))
          : fail("UnsupportedValue", field),
      Text: ({ field, op, value }) =>
        withOperand(field, (operand) => leaf(textSql(operand, op, value), positive)),
      Present: ({ field }) =>
        withOperand(field, (operand) =>
          positive ? sql`${operand.expression} is not null` : sql`${operand.expression} is null`,
        ),
      Exists: ({ relationship, filter }) =>
        Result.flatMap(relationshipOf(context.target, relationship), (related) =>
          Result.map(
            filterSql(filter, { target: related.target, encode: context.encode }, true),
            (inner) =>
              sql`${sql.raw(positive ? "exists" : "not exists")} (select 1 from ${fromSql(related.from)} where ${related.on} and ${inner})`,
          ),
        ),
      And: ({ filters }) => junction(filters, positive),
      Or: ({ filters }) => junction(filters, !positive),
      Not: ({ filter }) => filterSql(filter, context, !positive),
    }),
    // Later minors of effect-ext have filters the installed one may not.
    Match.orElse((other: { readonly field?: string }) =>
      fail("UnsupportedFilter", other.field ?? ""),
    ),
  );
};

/** One key of the order: an operand, its direction, and whether it can read `NULL`. */
interface Key {
  readonly path: string;
  readonly operand: Operand;
  readonly direction: "asc" | "desc";
  readonly nullable: boolean;
}

/**
 * Whether an operand is a base table's own `NOT NULL` column. A view's column
 * reports its source table's `notNull` even when a left join nulls it, and
 * reads as a column of an aliased table, so an alias's columns don't count.
 */
const isNotNullTableColumn = (operand: Operand): boolean =>
  is(operand.expression, Column) &&
  operand.expression.notNull &&
  !isTableAlias(getColumnTable(operand.expression));

/**
 * `None` sorts first ascending, as in `Query.run`, and so last descending. A
 * key that can't be `NULL` takes no `NULLS` clause, which a default index
 * (`NULLS LAST`, scanned backward for `DESC`) can then serve.
 */
const orderSql = (key: Key): SQL =>
  key.nullable
    ? key.direction === "asc"
      ? sql`${orderForm(key.operand)} asc nulls first`
      : sql`${orderForm(key.operand)} desc nulls last`
    : sql`${orderForm(key.operand)} ${sql.raw(key.direction)}`;

/**
 * A bound the first key implies, ANDed ahead of the disjunction so an index
 * on that key can start the scan at the cursor: ascending, every row after a
 * value is at or past it (`NULL`s precede it); descending, at or before it,
 * when no `NULL` can follow it.
 */
const leadingBound = (key: Key, after: Cursor, encode: Encode): Option.Option<SQL> =>
  Option.flatMap(Option.flatten(Record.get(after, key.path)), (value) =>
    key.direction === "asc"
      ? Option.some(compareSql(key.operand, "gte", value, encode))
      : key.nullable
        ? Option.none()
        : Option.some(compareSql(key.operand, "lte", value, encode)),
  );

/**
 * The rows strictly after `after` in the order: for each key, the earlier
 * keys equal and this one past it, `NULL` (`None`) counting as least.
 */
const afterSql = (keys: ReadonlyArray<Key>, after: Cursor, encode: Encode): SQL =>
  Option.match(
    Option.flatMap(Array.head(keys), (first) => leadingBound(first, after, encode)),
    {
      onNone: () => keysetSql(keys, after, encode),
      onSome: (bound) => sql`${bound} and ${keysetSql(keys, after, encode)}`,
    },
  );

/** {@link afterSql}'s disjunction: each key past the cursor, the earlier ones equal to it. */
const keysetSql = (keys: ReadonlyArray<Key>, after: Cursor, encode: Encode): SQL => {
  const valueOf = (key: Key) => Option.flatten(Record.get(after, key.path));
  const equal = (key: Key): SQL =>
    Option.match(valueOf(key), {
      onNone: () => sql`${key.operand.expression} is null`,
      onSome: (value) => compareSql(key.operand, "eq", value, encode),
    });
  const past = (key: Key): SQL =>
    Option.match(valueOf(key), {
      onNone: () =>
        key.direction === "asc" ? sql`${key.operand.expression} is not null` : sql`false`,
      onSome: (value) =>
        key.direction === "asc"
          ? compareSql(key.operand, "gt", value, encode)
          : sql`(${compareSql(key.operand, "lt", value, encode)} or ${key.operand.expression} is null)`,
    });
  const branches = Array.map(keys, (key, index) =>
    sql.join([...Array.map(keys.slice(0, index), equal), past(key)], sql` and `),
  );
  return Array.match(branches, {
    onEmpty: () => sql`false`,
    onNonEmpty: (all) =>
      sql`(${sql.join(
        Array.map(all, (branch) => sql`(${branch})`),
        sql` or `,
      )})`,
  });
};

/**
 * Compile `query` over `target`. The rows it selects, in its order, are the
 * rows `Query.run` returns over the same records:
 *
 * - An `Option` field is a nullable column: `None` fails every test, `ne`
 *   included, and passes its negation; `None` sorts first ascending.
 * - Strings compare and sort by code point (`COLLATE "C"`); a `uuid` column
 *   compares as text, so a malformed id matches nothing.
 * - `Exists` is `EXISTS (SELECT 1 FROM <from> WHERE <on> AND <filter>)`.
 * - A path through a {@link Nested} struct is a correlated scalar subquery.
 *
 * `Query.run` keeps ties in input order, which SQL doesn't have: name a
 * `tiebreak` to make the order total. `after` starts the page past a
 * {@link Cursor}, before the query's own `offset`.
 *
 * Fails with {@link CompileError} on a field or relationship `target` lacks.
 *
 * @example
 * ```ts
 * import { strictEqual } from "node:assert";
 * import * as Compile from "@thomasfosterau/effect-drizzle-ext/Compile";
 * import * as Query from "@thomasfosterau/effect-ext/Query";
 * import { getColumns } from "drizzle-orm";
 * import { integer, PgDialect, pgTable, text } from "drizzle-orm/pg-core";
 * import { pipe } from "effect/Function";
 * import * as Option from "effect/Option";
 * import * as Result from "effect/Result";
 *
 * const posts = pgTable("posts", { id: text("id").primaryKey(), title: text("title"), rank: integer("rank") });
 * const f = Query.fields<{ id: string; title: string; rank: Option.Option<number> }>();
 * const query = pipe(
 *   Query.make<{ id: string; title: string; rank: Option.Option<number> }>(),
 *   Query.where(f.gt("rank", 2)),
 *   Query.orderBy(f.desc("rank")),
 *   Query.take(10),
 * );
 * const compiled = Result.getOrThrow(
 *   Compile.compile(query, { fields: getColumns(posts) }, { tiebreak: ["id"] }),
 * );
 * const dialect = new PgDialect();
 * strictEqual(dialect.sqlToQuery(Option.getOrThrow(compiled.where)).sql, '"posts"."rank" > $1');
 * strictEqual(compiled.orderBy.length, 2);
 * ```
 */
export const compile = <A>(
  query: Query.Query<A>,
  target: Target,
  options: Options = {},
): Result.Result<Compiled, CompileError> => {
  const encode = options.encode ?? defaultEncode;
  const notNull = options.notNull ?? [];
  const filter: Query.Expr = query.filter;
  const sorts = [
    ...Array.map(query.sort, (sort) => ({ path: sort.field, direction: sort.direction })),
    ...Array.map(options.tiebreak ?? [], (path) => ({ path, direction: "asc" as const })),
  ];
  return Result.gen(function* () {
    const keys = yield* Result.all(
      Array.map(sorts, (sort) =>
        Result.map(resolve(target, sort.path), (operand): Key => ({
          ...sort,
          operand,
          nullable: !Array.contains(notNull, sort.path) && !isNotNullTableColumn(operand),
        })),
      ),
    );
    const own = Predicate.isTagged(filter, "All")
      ? Option.none<SQL>()
      : Option.some(yield* filterSql(filter, { target, encode }, true));

    const page = Option.map(Option.fromUndefinedOr(options.after), (after) =>
      afterSql(keys, after, encode),
    );
    const conditions = Array.getSomes([own, page]);
    return {
      where: Array.match(conditions, {
        onEmpty: () => Option.none(),
        onNonEmpty: (all) => Option.some(sql.join(all, sql` and `)),
      }),
      orderBy: Array.map(keys, orderSql),
      limit: query.limit,
      offset: query.offset,
    };
  });
};

/** A path's value as `Query.run` reads it: through `Option`s, `None` when absent. */
const readPath = <A>(record: A, path: string): Option.Option<Value> =>
  Option.filter(
    Array.reduce(path.split("."), Option.some<Query.Compare["value"]>(record), (current, segment) =>
      Option.flatMap(current, (value) => {
        const inner = Option.isOption(value) ? Option.getOrUndefined(value) : value;
        return Predicate.hasProperty(inner, segment) && Object.hasOwn(inner, segment)
          ? Option.fromUndefinedOr(inner[segment])
          : Option.none();
      }),
    ).pipe(Option.flatMap((value) => (Option.isOption(value) ? value : Option.some(value)))),
    isValue,
  );

/**
 * The {@link Cursor} past `record`: its values for `query`'s sort fields and
 * the `tiebreak` fields, read as `Query.run` reads them.
 *
 * @example
 * ```ts
 * import { deepStrictEqual } from "node:assert";
 * import * as Compile from "@thomasfosterau/effect-drizzle-ext/Compile";
 * import * as Query from "@thomasfosterau/effect-ext/Query";
 * import * as Option from "effect/Option";
 *
 * type Post = { id: string; rank: number };
 * const query = Query.orderBy(Query.fields<Post>().desc("rank"))(Query.make<Post>());
 * deepStrictEqual(Compile.cursor(query, { id: "p-2", rank: 3 }, ["id"]), {
 *   rank: Option.some(3),
 *   id: Option.some("p-2"),
 * });
 * ```
 */
export const cursor = <A>(
  query: Query.Query<A>,
  record: A,
  tiebreak: ReadonlyArray<string> = [],
): Cursor =>
  Record.fromEntries(
    Array.map([...Array.map(query.sort, (sort) => sort.field), ...tiebreak], (path) => [
      path,
      readPath(record, path),
    ]),
  );

/**
 * A {@link Nested} struct read from `from`'s row that `on` correlates.
 */
export const nested = (from: From, on: SQL, target: Target): Nested => ({
  _tag: "Nested",
  from,
  on,
  target,
});
