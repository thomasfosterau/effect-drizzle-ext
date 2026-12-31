/**
 * The annotation entry's JSON:API projection (no Drizzle): reads `dbColumn`
 * annotations off `@thomasfosterau/effect-jsonapi` resource attributes, and
 * `defineResourceTree`. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/core/jsonapi.md).
 *
 * @module JsonApi
 */

import * as Ast from "@thomasfosterau/effect-ext/Ast";
import { Filter, Resource } from "@thomasfosterau/effect-jsonapi";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  dbTable as coreDbTable,
  readDbTable as coreReadDbTable,
  numericBounds,
  DB_COLUMN_KEY,
  isDbColumn,
  type ColumnBounds,
  type DbColumn,
  type TableAnnotated as CoreTableAnnotated,
  type DbTableOf as CoreDbTableOf,
  type DbTable,
  type TableMeta,
  type UnwrapColumn,
  type EntryKeyedFields,
  type FieldColumnsMetaOf,
  fieldColumns,
} from "./Annotation.ts";
import * as FilterPredicate from "./Predicate.ts";
import { buildTree, treeError, type LevelSpec, type Tree } from "./internal/tree.ts";

export type { DbTable, TableMeta };

/**
 * Any `Resource.make` resource definition. Re-exported so a derivation layer
 * can name the constraint of {@link ResourceColumnsMetaOf} without importing
 * `@thomasfosterau/effect-jsonapi` directly.
 */
export type AnyResource = Resource.Any;

/**
 * The underlying schema of an attribute field. A `Resource.attribute`
 * descriptor carries the schema `S` in its config (recoverable through the
 * `Resource.Attribute` type), peeling the `resource: "optional"` `optionalKey`
 * wrapper that would otherwise bury the `dbColumn` phantom; a plain annotated
 * attribute (e.g. `dbColumn(schema, …)` passed directly) is its own schema.
 */
type UnderlyingSchema<A> =
  A extends Resource.Attribute<infer S, infer _R, infer _C, infer _U, infer _Cl> ? S : A;

/**
 * The db-column metadata map a resource definition projects to, keyed by the
 * attributes that declare a `dbColumn` (others drop out of the map entirely).
 * Recovers each attribute's underlying schema (peeling the descriptor + any
 * `optionalKey` resource wrapper) and reads its phantom via
 * {@link UnwrapColumn}. The resource-shaped counterpart of
 * `FieldColumnsMetaOf`.
 */
export type ResourceColumnsMetaOf<R extends AnyResource> = {
  readonly [
    K in keyof Resource.AttributesOf<R> as [
      UnwrapColumn<UnderlyingSchema<Resource.AttributesOf<R>[K]>>,
    ] extends [never]
      ? never
      : K
  ]: UnwrapColumn<UnderlyingSchema<Resource.AttributesOf<R>[K]>>;
};

/**
 * Project a resource definition's per-attribute {@link DbColumn} metadata into
 * plain data the derivation consumes, dropping attributes that declare no
 * column. Reads the annotation via `Resource.attributeAnnotations`, which
 * resolves each attribute schema's annotations — including through the
 * `optionalKey` wrapper a `resource: "optional"` attribute carries, whose AST
 * is the inner schema's. The type-level counterpart is
 * {@link ResourceColumnsMetaOf}.
 */
export const resourceColumns = (resource: AnyResource): Record<string, DbColumn> =>
  // `Resource.attributeAnnotations` (an optional peer, outside this workspace)
  // reports an attribute with no annotations as a literal `undefined` entry;
  // the foreign `undefined` becomes an `Option` on the same expression.
  Record.getSomes(
    Record.map(Resource.attributeAnnotations(resource), (annotations) =>
      Option.liftPredicate(annotations?.[DB_COLUMN_KEY], isDbColumn),
    ),
  );

/**
 * Project a resource definition's per-attribute numeric bounds into plain data
 * a `CHECK`-constraint derivation consumes: for each `dbColumn`-annotated
 * attribute whose schema carries numeric-bound checks, the bounds paired with
 * the column metadata. Attributes without a column, or without bounds, drop.
 * The Drizzle-emitting counterpart is the `./JsonApiDerive` entry's
 * `deriveCheckConstraints`.
 */
export const resourceColumnBounds = (resource: AnyResource): Record<string, ColumnBounds> => {
  const fields: Schema.Struct.Fields = Resource.attributes(resource);
  return Record.getSomes(
    Record.map(resourceColumns(resource), (column, name) =>
      Option.map(
        Option.flatMap(Record.get(fields, name), numericBounds),
        (bounds): ColumnBounds => ({
          column,
          ...bounds,
        }),
      ),
    ),
  );
};

// ── Resource projection shapes ────────────────────────────────────────

/**
 * The resource-projection shape of one `Resource.make` attribute, as plain
 * data — what an operation factory needs to derive a row → resource mapper
 * and a version-table column map from the model alone:
 *
 * - `date` (a `createdAt` / `updatedAt` / `deletedAt`-style `Date`) → a
 *   timestamp axis the mapper reads from the chain rather than a column,
 * - `array` (a materialised-list attribute a flat view does not carry) → a
 *   placeholder the mapper fills from a join,
 * - `optional` (an `optionalKey` resource projection) → the value drops when
 *   the column is absent rather than surfacing as a present `undefined`,
 * - everything else (including a `NullOr` column read straight off a view) →
 *   passthrough.
 *
 * `column` is the column the attribute's `dbColumn` annotation names, `none`
 * for an attribute that declares none. It is an `Option` rather than an
 * optional key by design: this is a reader the library owns, and the family
 * rule is that such readers return `Option` (only config handed to Drizzle or
 * a driver keeps `?: T | undefined`).
 */
export interface ResourceAttributeProjection {
  readonly key: string;
  /** The resource projection is an `optionalKey` (drops when absent). */
  readonly optional: boolean;
  /** The attribute schema accepts `null` (a `Schema.NullOr`). */
  readonly nullable: boolean;
  /** The attribute schema is an array (a materialised-list attribute). */
  readonly array: boolean;
  /** The attribute schema decodes an ISO string to a `Date` (a timestamp axis). */
  readonly date: boolean;
  /** The column the attribute backs, if it declares one. */
  readonly column: Option.Option<string>;
}

/**
 * Project a `Resource.make` definition's resource-object attributes into
 * ordered plain-data {@link ResourceAttributeProjection}s (declaration
 * order). Optionality is read off each field's AST (`optionalKey` marks the
 * property optional); nullability, array-ness and date-ness are recovered by
 * behavioural decode probes through each schema's JSON codec (the wire
 * reading), so the read stays robust across schema-AST shapes (a `NullOr` of
 * a transformation, a branded array, …). Each trait is
 * `@thomasfosterau/effect-ext`'s `Ast` predicate of the same name.
 *
 * Input-only attributes (`resource: false`) are not on the resource object,
 * and so not here. The `column` read is {@link resourceColumns}'.
 */
export const resourceAttributeProjections = (
  resource: AnyResource,
): ReadonlyArray<ResourceAttributeProjection> => {
  const fields: Schema.Struct.Fields = Resource.attributes(resource);
  const columns = resourceColumns(resource);
  return Array.map(Record.toEntries(fields), ([key, schema]) => ({
    key,
    optional: Ast.isOptionalKey(schema),
    nullable: Ast.acceptsNull(schema),
    array: Ast.isArray(schema),
    date: Ast.isDate(schema),
    column: Option.fromNullishOr(columns[key]?.column),
  }));
};

// ── Table-level annotation, narrowed to resources ─────────────────────

/**
 * A resource definition carrying db-table metadata `M` in a type-level phantom
 * — `TableAnnotated` from the annotation entry with its target narrowed to a
 * resource.
 */
export type TableAnnotated<R extends AnyResource, M extends TableMeta> = CoreTableAnnotated<R, M>;

/** Recovers the db-table metadata phantom from a resource, or `never`. */
export type DbTableOf<R> = CoreDbTableOf<R>;

/**
 * Annotate a resource definition with the database table it backs. The
 * annotation entry's `dbTable`, narrowed to `R extends AnyResource`: it
 * attaches the metadata as a non-enumerable symbol property and returns the
 * **same** resource object, so `Resource.make`'s assigned properties (`type`,
 * `Id`, `identifier`, …) and the referential identity a registry compares by
 * both survive.
 */
export const dbTable = <R extends AnyResource, const M extends TableMeta>(
  resource: R,
  meta: M,
): TableAnnotated<R, M> => coreDbTable(resource, meta);

/**
 * A {@link dbTable} constrained to a specific level union `Level`, requiring
 * the full {@link DbTable} metadata. A consumer pins its own levels once —
 * `const dbTable = dbTableFor<LeafLevel>()` — so an annotation naming a level
 * the derivation has no parent binding for is a type error at the annotation
 * site.
 */
export const dbTableFor =
  <Level extends string>() =>
  <R extends AnyResource, const M extends DbTable<Level>>(
    resource: R,
    meta: M,
  ): TableAnnotated<R, M> =>
    coreDbTable(resource, meta);

/**
 * Read the db-table metadata off a resource at runtime. `Option.none()` when
 * the resource carries none. Typed to the {@link TableMeta} floor; a consumer
 * that annotated with a {@link DbTable} recovers its `level` through the
 * {@link DbTableOf} phantom.
 */
export const readDbTable = (resource: AnyResource): Option.Option<TableMeta> =>
  coreReadDbTable(resource);

// ── Tree ──────────────────────────────────────────────────────────────

/** The resource an entry's `leaf` holds, when it holds one. */
type EntryResource<E> = E extends { readonly leaf?: infer L }
  ? Exclude<L, undefined> extends AnyResource
    ? Exclude<L, undefined>
    : never
  : never;

/** The fields an entry's `columns` declares; `{}` when absent. */
type EntryLevelFields<E> = E extends { readonly columns?: infer F }
  ? Exclude<F, undefined> extends Schema.Struct.Fields
    ? Exclude<F, undefined>
    : Record<never, never>
  : Record<never, never>;

/**
 * The typed column metadata of a {@link defineResourceTree} declaration `S`:
 * per level, its level columns' `DbColumn` map and its leaf resource's
 * attribute columns. The phantom the table derivation reads.
 */
export type ResourceTreeMeta<S> = {
  readonly [K in keyof S]: {
    readonly level: FieldColumnsMetaOf<EntryLevelFields<S[K]>>;
    readonly leaf: [EntryResource<S[K]>] extends [never]
      ? Record<never, never>
      : ResourceColumnsMetaOf<EntryResource<S[K]>>;
    readonly keyed: FieldColumnsMetaOf<EntryKeyedFields<S[K]>>;
  };
};

/**
 * The constraint a resource tree declaration `S` is checked against: the
 * core `CheckedTreeSpec`, with each leaf a `Resource.make` definition whose
 * wire `type` is the level's own name. A leaf filed under another name, or a
 * parent naming no level (or the level itself), is a type error.
 */
export type CheckedResourceTreeSpec<S, Ext> = {
  readonly [K in keyof S]: LevelSpec<
    Exclude<keyof S & string, K>,
    AnyResource & { readonly type: K }
  > &
    Ext;
};

/**
 * A {@link defineResourceTree} whose every entry also carries the consumer's
 * extension record `Ext`, which the library never reads (pulpit's
 * `RegistryEntry` flags). Pin it once — `const defineTree =
 * defineResourceTreeFor<RegistryFlags>()`. Throws `DerivationError` at module
 * load as `defineResourceTree` does.
 */
export const defineResourceTreeFor =
  <Ext extends object>() =>
  <const S extends CheckedResourceTreeSpec<S, Ext>>(spec: S): Tree<S, ResourceTreeMeta<S>> =>
    buildTree<S, AnyResource, ResourceTreeMeta<S>>(spec, {
      levelColumns: fieldColumns,
      leafColumns: (resource, name) =>
        resource.type === name
          ? resourceColumns(resource)
          : treeError(
              `leaf "${name}" carries resource "${resource.type}"; a leaf's name is its resource's type`,
            ),
    });

/**
 * The core entry's `defineTree` over `Resource.make` definitions: each leaf's
 * `leaf` is the resource whose wire `type` is the level's name (the
 * discriminator value), and its domain columns are the resource's
 * `dbColumn`-annotated attributes. Every other check is the core one. Throws
 * `DerivationError` at module load for a leaf whose resource `type` isn't its
 * name, and for every structural fault `defineTree` names.
 *
 * @example
 * ```ts
 * import { dbColumn } from "@thomasfosterau/effect-drizzle-ext/Annotation";
 * import { defineResourceTree } from "@thomasfosterau/effect-drizzle-ext/JsonApi";
 * import * as Ast from "@thomasfosterau/effect-ext/Ast";
import { Resource } from "@thomasfosterau/effect-jsonapi";
 * import * as Schema from "effect/Schema";
 *
 * const Book = Resource.make("book", {
 *   attributes: {
 *     pages: dbColumn(Schema.Finite, { column: "pages", pg: "integer", notNull: false }),
 *   },
 * });
 *
 * const tree = defineResourceTree({
 *   work: {
 *     columns: { title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }) },
 *   },
 *   book: { parent: "work", leaf: Book },
 * });
 *
 * console.log(tree.leaves); // ["book"]
 * ```
 */
export const defineResourceTree: <const S extends CheckedResourceTreeSpec<S, Record<never, never>>>(
  spec: S,
) => Tree<S, ResourceTreeMeta<S>> = defineResourceTreeFor<Record<never, never>>();

// ── Filter → Predicate ─────────────────────────

/**
 * A decoded filter literal as a `./Predicate` value: a string, number,
 * bigint, boolean or `Date` as itself, an Effect `DateTime` as its `Date`,
 * anything else none (the node it sits in becomes unknown, so it matches no
 * row).
 */
export const filterLiteral = <A>(value: A): Option.Option<FilterPredicate.Value> => {
  if (
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBigInt(value) ||
    Predicate.isBoolean(value) ||
    Predicate.isDate(value)
  ) {
    return Option.some(value);
  }
  return DateTime.isDateTime(value) ? Option.some(DateTime.toDateUtc(value)) : Option.none();
};

/** How {@link predicateFromFilter} reads a filter. */
export interface PredicateFromFilterOptions {
  /** A literal as a predicate value; defaults to {@link filterLiteral}. */
  readonly literal?: <A>(field: string, value: A) => Option.Option<FilterPredicate.Value>;
}

/**
 * Compile a decoded JSON:API `Filter.Ast` to a `./Predicate` over the same
 * field names, which `./Where` renders over a view's columns. The filter
 * profile's three-valued logic carries over node for node: a negated null
 * test is `not(isNull)`, and a literal the `literal` option can't read makes its node
 * unknown, so it admits no row, negated or not.
 *
 * @example
 * ```ts
 * import { deepStrictEqual } from "node:assert";
 * import { Filter } from "@thomasfosterau/effect-jsonapi";
 * import { predicateFromFilter } from "@thomasfosterau/effect-drizzle-ext/JsonApi";
 * import * as Predicate from "@thomasfosterau/effect-drizzle-ext/Predicate";
 *
 * deepStrictEqual(
 *   predicateFromFilter(Filter.and(Filter.eq("status", "open"), Filter.isNull("closedAt", true))),
 *   Predicate.and(Predicate.eq("status", "open"), Predicate.not(Predicate.isNull("closedAt"))),
 * );
 * ```
 */
export const predicateFromFilter = (
  filter: Filter.Ast,
  options: PredicateFromFilterOptions = {},
): FilterPredicate.Predicate => {
  const literal = options.literal ?? (<A>(_field: string, value: A) => filterLiteral(value));
  const values = <A>(field: string, list: ReadonlyArray<A>) =>
    Option.all(Array.map(list, (value) => literal(field, value)));
  const go = (node: Filter.Ast): FilterPredicate.Predicate =>
    Match.value(node).pipe(
      Match.tagsExhaustive({
        Compare: ({ op, field, value }) =>
          Option.match(literal(field, value), {
            onNone: () => FilterPredicate.unknown,
            onSome: (innerValue) => compareBy[op](field, innerValue),
          }),
        In: ({ field, values: list }) =>
          Option.match(values(field, list), {
            onNone: () => FilterPredicate.unknown,
            onSome: (vs) => FilterPredicate.isIn(field, vs),
          }),
        NotIn: ({ field, values: list }) =>
          Option.match(values(field, list), {
            onNone: () => FilterPredicate.unknown,
            onSome: (vs) => FilterPredicate.notIn(field, vs),
          }),
        IsNull: ({ field, negated }) =>
          negated
            ? FilterPredicate.not(FilterPredicate.isNull(field))
            : FilterPredicate.isNull(field),
        And: ({ members }) => FilterPredicate.and(...Array.map(members, go)),
        Or: ({ members }) => FilterPredicate.or(...Array.map(members, go)),
        Not: ({ member }) => FilterPredicate.not(go(member)),
      }),
    );
  return go(filter);
};

const compareBy = {
  eq: FilterPredicate.eq,
  ne: FilterPredicate.ne,
  lt: FilterPredicate.lt,
  lte: FilterPredicate.lte,
  gt: FilterPredicate.gt,
  gte: FilterPredicate.gte,
} as const;
