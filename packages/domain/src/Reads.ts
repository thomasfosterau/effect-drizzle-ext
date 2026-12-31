/**
 * The kernel's reads (`Read.make`) on PostgreSQL: each read compiled with
 * core's `./Compile` over its type's leaf view, a supertype's view ranging
 * over its extent, relationships and inverses as correlated `EXISTS`, and
 * translatable fields served from the keyed `locale` level. A computed field
 * filters and sorts in SQL where the application implements it there, and
 * in memory otherwise.
 *
 * @module Reads
 */
import * as Compile from "@thomasfosterau/effect-drizzle-ext/Compile";
import type { TransientFailure } from "@thomasfosterau/effect-domain/Errors";
import * as Locale from "@thomasfosterau/effect-domain/Locale";
import * as Read from "@thomasfosterau/effect-domain/Read";
import type * as Relationship from "@thomasfosterau/effect-domain/Relationship";
import type * as Type from "@thomasfosterau/effect-domain/Type";
import { LanguageRange } from "@thomasfosterau/effect-ext/Langtag";
import * as Query from "@thomasfosterau/effect-ext/Query";
import { Column, getTableColumns, is, SQL, sql, type View } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  getTableConfig,
  getViewConfig,
  type PgTable,
  pgTable,
  type PgView,
  text,
} from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { decodeFields, type Row } from "./internal/fields.ts";
import { LOCALE_KEY, type OntologySpec, translationField } from "./OntologyTree.ts";
import { fromDriverError } from "./Transaction.ts";

/**
 * One aggregate's storage, as {@link layer} reads it: the tree
 * `OntologyTree.make` derived, the tables `makeTreeTables` built from it and
 * the views `makeTreeViews` built over them.
 */
export interface Storage {
  readonly tree: { readonly spec: OntologySpec };
  readonly tables: {
    readonly root: { readonly identity: PgTable };
    readonly keyed: Readonly<Record<string, PgTable>>;
  };
  readonly views: { readonly leaves: Readonly<Record<string, View>> };
}

/**
 * A computed field in SQL: an expression over the row's fields (each a
 * column reference, a nested path as `"<field>.<path>"`), with `mapWith` the
 * column it compares as. A string expression mapped with a text column
 * compares and sorts by code point, as in memory.
 */
export type ComputedSql = (fields: Readonly<Record<string, SQL.Aliased>>) => SQL;

/**
 * The select surface {@link layer} runs a read on: `database.readHandle`'s
 * handle, the open transaction's inside one.
 */
export interface Selector {
  readonly select: (fields: Record<string, SQL.Aliased>) => {
    readonly from: (source: SQL) => SelectChain;
  };
}

/** The part of a Drizzle select this module chains: an Effect of its rows. */
interface SelectChain extends Effect.Effect<ReadonlyArray<Row>, unknown> {
  where(condition: SQL | undefined): SelectChain;
  orderBy(...keys: ReadonlyArray<SQL>): SelectChain;
  offset(offset: number): SelectChain;
  limit(limit: number): SelectChain;
}

/** What {@link layer} implements a read over. */
export interface Options<Key extends string> {
  /** Every aggregate the read's type, its relationships' ranges and its inverses' domains live in. */
  readonly storage: ReadonlyArray<Storage>;
  /** `database.readHandle`: reads run in the caller's open transaction, or on the pool. */
  readonly readHandle: Effect.Effect<unknown, never, Key>;
  /** Computed fields implemented in SQL, by name; the rest filter and sort in memory. */
  readonly computed?: Readonly<Record<string, ComputedSql>>;
}

/**
 * The defect a read dies with when `Options.storage` lacks what it reads: no
 * tree for a type, no leaf view, or no column for a field. A misconfigured
 * layer, never a runtime condition.
 */
export class StorageMismatch extends Schema.TaggedError<
  StorageMismatch,
  { readonly brand: unique symbol }
>()("StorageMismatch", { type: Schema.String, message: Schema.String }) {}

/** Throws {@link StorageMismatch}: inside a read's Effect, a defect. */
const mismatch = (type: string, message: string) => () => new StorageMismatch({ type, message });

// ── Columns ───────────────────────────────────────────────────────────────

/**
 * Columns an expression compares and decodes as, for `mapWith` in a
 * {@link ComputedSql}: `text` compares and sorts by code point.
 */
export const decoders = pgTable("effect_drizzle_ext_domain_reads", {
  text: text("text"),
  number: doublePrecision("number"),
  boolean: boolean("boolean"),
});

/** A schema-qualified relation name. */
const qualified = (schema: string | undefined, name: string): SQL =>
  schema === undefined
    ? sql`${sql.identifier(name)}`
    : sql`${sql.identifier(schema)}.${sql.identifier(name)}`;

/**
 * Column `name` of the relation aliased `alias`, compared and decoded as
 * `decoder`. Drizzle renders an aliased field as its `origin` and alias,
 * which is what a subquery's column is.
 */
const ref = (alias: string, name: string, decoder: Column): SQL.Aliased =>
  Object.assign(sql`${sql.identifier(alias)}.${sql.identifier(name)}`.mapWith(decoder).as(name), {
    origin: alias,
  });

/** The column an expression decodes as (its `mapWith`), text when it has none. */
const decoderOf = (expression: SQL): Column =>
  Predicate.hasProperty(expression, "decoder") && is(expression.decoder, Column)
    ? expression.decoder
    : decoders.text;

/** A view's relation and each field's column name and decoding column. */
interface ViewInfo {
  readonly relation: SQL;
  readonly columns: Readonly<Record<string, { readonly name: string; readonly decoder: Column }>>;
}

const viewInfo = (view: View): ViewInfo => {
  // SAFETY: `Storage.views` holds `makeTreeViews(...).leaves`, each a `pgView`.
  const config = getViewConfig(view as PgView);
  const columns = Record.filterMap(config.selectedFields, (field) => {
    if (is(field, Column)) return Result.succeed({ name: field.name, decoder: field });
    if (is(field, SQL.Aliased)) {
      const decoder = Predicate.hasProperty(field.sql, "decoder") ? field.sql.decoder : undefined;
      return Result.succeed({
        name: field.fieldAlias,
        decoder: is(decoder, Column) ? decoder : decoders.text,
      });
    }
    return Result.failVoid;
  });
  return { relation: qualified(config.schema, config.name), columns };
};

/** How a JSON path's leaf is read: the cast of its `#>>` text, and the column it compares as. */
interface JsonLeaf {
  readonly cast: string;
  readonly decoder: Column;
}

const numberLeaf: JsonLeaf = { cast: "double precision", decoder: decoders.number };
const booleanLeaf: JsonLeaf = { cast: "boolean", decoder: decoders.boolean };
const textLeaf: JsonLeaf = { cast: "text", decoder: decoders.text };

/** The {@link JsonLeaf} of an encoded schema: a number, a boolean, or text. */
const leafOf = (ast: SchemaAST.AST): JsonLeaf => {
  const members = SchemaAST.isUnion(ast) ? ast.types : [ast];
  const holds = (tag: string, literal: Predicate.Predicate<unknown>) =>
    Array.some(
      members,
      (member) => member._tag === tag || (SchemaAST.isLiteral(member) && literal(member.literal)),
    );
  if (holds("Number", Predicate.isNumber)) return numberLeaf;
  if (holds("Boolean", Predicate.isBoolean)) return booleanLeaf;
  return textLeaf;
};

/**
 * The dotted paths into a struct field stored as `jsonb`: each leaf's
 * `#>>` text cast to its kind, so a filter or sort reaches `address.city`.
 */
const jsonPaths = (
  field: string,
  ast: SchemaAST.AST,
  column: SQL,
  path: ReadonlyArray<string> = [],
): ReadonlyArray<readonly [string, SQL, Column]> => {
  if (!SchemaAST.isObjects(ast)) {
    if (Array.isReadonlyArrayEmpty(path)) return [];
    const { cast, decoder } = leafOf(ast);
    return [
      [
        [field, ...path].join("."),
        sql`(${column} #>> ${textArray(path)})::${sql.raw(cast)}`,
        decoder,
      ],
    ];
  }
  return Array.flatMap(ast.propertySignatures, (signature) =>
    Predicate.isString(signature.name)
      ? jsonPaths(field, signature.type, column, [...path, signature.name])
      : [],
  );
};

// ── Sources ───────────────────────────────────────────────────────────────

/** A type's rows as a subquery: its `FROM` item and each field path's reference. */
interface Source {
  readonly from: SQL;
  readonly alias: string;
  readonly fields: Readonly<Record<string, SQL.Aliased>>;
  /** The stored (`dbColumn`-annotated) schema of each declared field. */
  readonly schemas: Schema.Struct.Fields;
}

/** The tree that stores `name`, and the leaf fields of it and its ancestors there. */
const storageOf = (storage: ReadonlyArray<Storage>, name: string) =>
  Option.map(
    Array.findFirst(storage, (each) => Record.has(each.tree.spec, name)),
    (found) => {
      const fieldsOf = (level: string): Schema.Struct.Fields => {
        const entry = found.tree.spec[level];
        if (entry === undefined) return {};
        const parents =
          entry.parent === undefined
            ? []
            : Predicate.isString(entry.parent)
              ? [entry.parent]
              : entry.parent;
        return Array.reduce(parents, entry.leaf, (fields, parent) => ({
          ...fieldsOf(parent),
          ...fields,
        }));
      };
      return { storage: found, fields: fieldsOf(name) };
    },
  );

/** The ordered candidates a locale preference list looks up: each range's fallbacks, lowercased. */
const candidatesOf = (locales: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.dedupe(
    Array.map(
      Array.flatMap(
        Array.filter(locales, (range) => range !== "*"),
        LanguageRange.fallbacks,
      ),
      (tag) => tag.toLowerCase(),
    ),
  );

const textArray = (values: ReadonlyArray<string>): SQL =>
  sql`array[${sql.join(
    Array.map(values, (value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;

/** Mints aliases unique within one compiled read. */
const aliases = () => {
  let next = 0;
  return (prefix: string) => `${prefix}${next++}`;
};

interface Scope {
  readonly read: Read.Any;
  readonly storage: ReadonlyArray<Storage>;
  readonly locales: ReadonlyArray<string>;
  readonly alias: (prefix: string) => string;
}

/** `base` with `columns` added, each computed over its row aliased `row`; `base` itself for none. */
const extend = (base: SQL, row: string, columns: ReadonlyArray<readonly [string, SQL]>): SQL =>
  Array.match(columns, {
    onEmpty: () => base,
    onNonEmpty: (all) =>
      sql`select ${sql.identifier(row)}.*, ${sql.join(
        Array.map(all, ([name, expression]) => sql`${expression} as ${sql.identifier(name)}`),
        sql`, `,
      )} from (${base}) ${sql.identifier(row)}`,
  });

/** One keyed `locale` table's rows: the key, the base flag and `translatable`'s translations. */
const keyedRows = (table: PgTable, translatable: ReadonlyArray<string>): SQL => {
  const config = getTableConfig(table);
  const columns = getTableColumns(table);
  const named = (key: string, as: string) =>
    Option.match(Record.get(columns, key), {
      onNone: () => sql`null as ${sql.identifier(as)}`,
      onSome: (each) => sql`${sql.identifier(each.name)} as ${sql.identifier(as)}`,
    });
  return sql`select ${sql.join(
    [
      named("id", "id"),
      named("version", "version"),
      named(LOCALE_KEY, LOCALE_KEY),
      named("localeBase", "locale_base"),
      ...Array.map(translatable, (field) =>
        named(translationField(field), translationField(field)),
      ),
    ],
    sql`, `,
  )} from ${qualified(config.schema, config.name)}`;
};

const served = sql.identifier("served");
const identifierResult = sql.identifier("v");

/**
 * The `served` lateral join: the head version's row of the first locale the
 * candidates name (by their order), else the base locale's; none for an
 * instance no locale has been written for.
 */
const servedJoin = (
  tables: ReadonlyArray<PgTable>,
  translatable: ReadonlyArray<string>,
  candidates: ReadonlyArray<string>,
): SQL => {
  const locale = sql`k.${sql.identifier(LOCALE_KEY)}`;
  const columns = [
    locale,
    ...Array.map(translatable, (field) => sql`k.${sql.identifier(translationField(field))}`),
  ];
  const union = sql.join(
    Array.map(tables, (table) => keyedRows(table, translatable)),
    sql` union all `,
  );
  return sql` left join lateral (select ${sql.join(columns, sql`, `)} from (${union}) k where k.id = ${identifierResult}.id and k.version = ${identifierResult}.version and (k.locale_base or lower(${locale}) = any(${textArray(candidates)})) order by array_position(${textArray(candidates)}, lower(${locale})) nulls last limit 1) ${served} on true`;
};

/** Where `type` is stored: its leaf view, identity table, keyed tables and stored field schemas. */
const locate = (scope: Scope, type: Type.Any) => {
  const found = Option.getOrThrowWith(
    storageOf(scope.storage, type.name),
    mismatch(type.name, "no storage holds it; pass its aggregate's tree, tables and views"),
  );
  const view = viewInfo(
    Option.getOrThrowWith(
      Record.get(found.storage.views.leaves, type.name),
      mismatch(type.name, "no leaf view; pass makeTreeViews(...) as views"),
    ),
  );
  const keys = Record.keys(type.fields);
  return {
    view,
    keys,
    identity: getTableConfig(found.storage.tables.root.identity),
    keyed: Array.filterMap(scope.read.ontology.extent(type), (member) =>
      Option.match(Record.get(found.storage.tables.keyed, member.name), {
        onNone: () => Result.failVoid,
        onSome: Result.succeed,
      }),
    ),
    schemas: Record.filter(found.fields, (_, key) => Array.contains(keys, key)),
    column: (key: string) =>
      Option.getOrThrowWith(
        Record.get(view.columns, key),
        mismatch(type.name, `its view has no column for ${key}`),
      ),
  };
};

/**
 * `type`'s extent as a subquery aliased `alias`: the leaf view's live rows
 * (a tombstone is absent), each declared field of `type` by its key, its
 * instance type, and for a localised type the served locale with each
 * translatable field in it (`coalesce`d to the base, whose text is in the
 * declared column). A struct field's nested paths and the `computed` fields
 * are columns of it too.
 */
const sourceOf = (
  scope: Scope,
  type: Type.Any,
  alias: string,
  computed: Readonly<Record<string, ComputedSql>> = {},
): Source => {
  const at = locate(scope, type);
  const translatable = Locale.translatable(type);
  const localised = Array.isReadonlyArrayNonEmpty(translatable);
  const serves = localised && Array.isReadonlyArrayNonEmpty(at.keyed);
  const own = (key: string) => sql`${identifierResult}.${sql.identifier(at.column(key).name)}`;
  const selected = Array.map(at.keys, (key) =>
    serves && Array.contains(translatable, key)
      ? sql`coalesce(${served}.${sql.identifier(translationField(key))}, ${own(key)}) as ${sql.identifier(key)}`
      : sql`${own(key)} as ${sql.identifier(key)}`,
  );
  const locale = serves
    ? [sql`${served}.${sql.identifier(LOCALE_KEY)} as ${sql.identifier(LOCALE_KEY)}`]
    : localised
      ? [sql`null::text as ${sql.identifier(LOCALE_KEY)}`]
      : [];
  const join = serves ? servedJoin(at.keyed, translatable, candidatesOf(scope.locales)) : sql``;
  const inner = sql`select ${sql.join(
    [sql`(${identifierResult}.id)::text as "id"`, sql`n.type as "type"`, ...selected, ...locale],
    sql`, `,
  )} from ${at.view.relation} ${identifierResult} inner join ${qualified(at.identity.schema, at.identity.name)} n on n.id = ${identifierResult}.id${join} where ${identifierResult}.action <> 'delete'`;
  const paths = Array.flatMap(Record.toEntries(at.schemas), ([key, schema]) =>
    jsonPaths(key, SchemaAST.toEncoded(schema.ast), sql`${sql.identifier(key)}`),
  );
  const fieldsAt = (row: string) => ({
    id: ref(row, "id", decoders.text),
    type: ref(row, "type", decoders.text),
    ...Record.fromEntries(
      Array.map(at.keys, (key) => [key, ref(row, key, at.column(key).decoder)]),
    ),
    ...Record.fromEntries(Array.map(paths, ([path, , decoder]) => [path, ref(row, path, decoder)])),
    ...(localised && { [LOCALE_KEY]: ref(row, LOCALE_KEY, decoders.text) }),
  });
  const pathed = extend(
    inner,
    "inner_row",
    Array.map(paths, ([path, expression]) => [path, expression] as const),
  );
  const computedSql = Record.map(computed, (compute) => compute(fieldsAt("pathed_row")));
  return {
    from: sql`(${extend(pathed, "pathed_row", Record.toEntries(computedSql))}) ${sql.identifier(alias)}`,
    alias,
    fields: {
      ...fieldsAt(alias),
      ...Record.map(computedSql, (expression, name) => ref(alias, name, decoderOf(expression))),
    },
    schemas: at.schemas,
  };
};

/** Whether `column` holds a JSON array rather than a SQL array. */
const isJson = (field: SQL.Aliased): boolean => {
  const decoder = Predicate.hasProperty(field.sql, "decoder") ? field.sql.decoder : undefined;
  return is(decoder, Column) && decoder.getSQLType().startsWith("json");
};

/** `id` among the ids `field` holds: one id, or a many relationship's array. */
const holds = (field: SQL.Aliased, cardinality: Relationship.Cardinality, id: SQL): SQL =>
  Match.value(cardinality).pipe(
    Match.when("one", () => sql`(${field.sql})::text = ${id}`),
    Match.when("many", () =>
      isJson(field) ? sql`(${field.sql}) ? ${id}` : sql`${id} = any(${field.sql})`,
    ),
    Match.exhaustive,
  );

/** The compile target over `source`: its fields, and each relationship and inverse of `type`. */
const targetOf = (scope: Scope, type: Type.Any, source: Source): Compile.Target => ({
  fields: source.fields,
  relationships: () => {
    const ontology = scope.read.ontology;
    const field = (name: string) =>
      Option.getOrThrowWith(
        Record.get(source.fields, name),
        mismatch(type.name, `no field ${name}`),
      );
    const related = (range: Type.Any, on: (related: Source) => SQL): Compile.Relationship => {
      const target = sourceOf(scope, range, scope.alias("r"));
      return { from: target.from, on: on(target), target: targetOf(scope, range, target) };
    };
    const forward = Array.map(
      ontology.relationships(type),
      (relationship) =>
        [
          relationship.name,
          related(relationship.range, (target) =>
            holds(
              field(relationship.name),
              relationship.cardinality,
              sql`${target.fields["id"]?.sql}`,
            ),
          ),
        ] as const,
    );
    const backward = Array.map(
      ontology.inverses(type),
      (inverse) =>
        [
          inverse.name,
          related(inverse.of.domain, (target) =>
            holds(
              Option.getOrThrowWith(
                Record.get(target.fields, inverse.of.name),
                mismatch(inverse.of.domain.name, `no field ${inverse.of.name}`),
              ),
              inverse.of.cardinality,
              sql`${field("id").sql}`,
            ),
          ),
        ] as const,
    );
    return Record.fromEntries([...forward, ...backward]);
  },
});

// ── Running ───────────────────────────────────────────────────────────────

/** The field paths `expr` tests at its own level (an `Exists` tests another record's). */
const pathsOf = (expr: Query.Expr): ReadonlyArray<string> =>
  Match.valueTags(expr, {
    All: () => [],
    Compare: ({ field }) => [field],
    In: ({ field }) => [field],
    Text: ({ field }) => [field],
    Present: ({ field }) => [field],
    Exists: () => [],
    And: ({ filters }) => Array.flatMap(filters, pathsOf),
    Or: ({ filters }) => Array.flatMap(filters, pathsOf),
    Not: ({ filter }) => pathsOf(filter),
  });

/**
 * `expr` for memory: each largest part that tests only SQL fields is a
 * boolean column computed in SQL (`placeholders`), so only the parts testing
 * an in-memory computed field are evaluated by `Query.run`.
 */
const parts = Query.fields<Readonly<Record<string, boolean>>>();

const split = (
  expr: Query.Expr,
  inMemory: (path: string) => boolean,
  placeholder: (expr: Query.Expr) => string,
): Query.Expr => {
  if (!Array.some(pathsOf(expr), inMemory)) {
    return parts.eq(placeholder(expr), true);
  }
  return Match.valueTags(expr, {
    All: (all) => all,
    Compare: (leaf) => leaf,
    In: (leaf) => leaf,
    Text: (leaf) => leaf,
    Present: (leaf) => leaf,
    Exists: (leaf) => leaf,
    And: ({ filters }) =>
      Query.and(...Array.map(filters, (each) => split(each, inMemory, placeholder))),
    Or: ({ filters }) =>
      Query.or(...Array.map(filters, (each) => split(each, inMemory, placeholder))),
    Not: ({ filter }) => Query.not(split(filter, inMemory, placeholder)),
  });
};

const compileOrDie = <A>(
  query: Query.Query<A>,
  target: Compile.Target,
  options?: Compile.Options,
) => Result.getOrThrowWith(Compile.compile(query, target, options), (error) => error);

/**
 * `read`'s implementation on PostgreSQL. Its rows are `read.type`'s leaf view
 * (which ranges over the type's extent), running the query `Read.run` narrowed
 * with the read's own filter, tenant scope and the caller's query, compiled by
 * `Compile.compile` with `id` as the tiebreak; `Exists` follows each
 * relationship and inverse into its range's or domain's view. With
 * `options.locales`, each row's translatable fields are those of the first
 * locale its instance carries (RFC 4647 lookup), else its base.
 *
 * A computed field is evaluated in memory for each row. A filter or sort on
 * one without SQL in `computed` reads every row the rest of the filter keeps,
 * with each part of the filter that SQL can answer computed as a column, and
 * finishes with `Query.run`; give it SQL to keep the window in the database.
 * It agrees with `Read.evaluate` (`READ-001`, effect-domain's
 * `Testing.verifyReads`). A driver failure is `TransientFailure` when a retry
 * may succeed, and otherwise a defect.
 *
 * @example
 * ```ts skip-type-checking
 * import { Reads } from "@thomasfosterau/effect-drizzle-ext-domain";
 *
 * const views = makeTreeViews(workTree, workTables, { schema });
 * const WorksLive = Reads.layer(Works, {
 *   storage: [{ tree: workTree, tables: workTables, views }],
 *   readHandle: database.readHandle,
 * });
 * ```
 */
export const layer = <
  Name extends string,
  T extends Type.Any,
  Ps extends Schema.Struct.Fields,
  C extends Record.ReadonlyRecord<string, Read.Computed<unknown>>,
  const Key extends string,
>(
  read: Read.Read<Name, T, Ps, C>,
  options: Options<Key>,
): Layer.Layer<Read.For<Name>, never, Key> =>
  Layer.effect(
    read.Implementation,
    Effect.map(Effect.context<Key>(), (context) =>
      read.Implementation.of({
        run: (_params, query, runOptions) =>
          // SAFETY: the rows are `read.result`'s: `rowOf` builds each from the
          // read's declared fields (decoded), its computed fields and its locale.
          run(read, options, query, runOptions ?? {}).pipe(
            Effect.provideContext(context),
          ) as Effect.Effect<ReadonlyArray<Read.Row<Read.RowFields<T, C>>>, TransientFailure>,
      }),
    ),
  );

/** How one run of a read selects its rows, and what is left to do in memory. */
interface Plan {
  readonly source: Source;
  readonly selection: Readonly<Record<string, SQL.Aliased>>;
  readonly compiled: Compile.Compiled;
  readonly finish: (rows: ReadonlyArray<Row>) => ReadonlyArray<Row>;
}

const PART = "__part";

/**
 * A plan with the work in memory: every row, each part of `filter` SQL can
 * answer selected as a boolean column, and `Query.run` for the rest, the
 * sort and the window.
 */
const inMemoryPlan = (
  source: Source,
  target: Compile.Target,
  selection: Readonly<Record<string, SQL.Aliased>>,
  filter: Query.Expr,
  query: Query.Query<never>,
  inMemory: (path: string) => boolean,
): Plan => {
  const columns: Array<readonly [string, SQL.Aliased]> = [];
  const placeholder = (expr: Query.Expr) => {
    const name = `${PART}${columns.length}`;
    const where = compileOrDie({ ...Query.make(), filter: expr }, target).where;
    const answer = sql`coalesce(${Option.getOrElse(where, () => sql`true`)}, false)`;
    columns.push([name, answer.mapWith(decoders.boolean).as(name)]);
    return name;
  };
  const rest = split(filter, inMemory, placeholder);
  const window: Query.Query<Row> = {
    filter: rest,
    sort: Array.map(query.sort, ({ field, direction }) => ({ field, direction })),
    offset: query.offset,
    limit: query.limit,
  };
  return {
    source,
    selection: { ...selection, ...Record.fromEntries(columns) },
    compiled: compileOrDie(Query.make(), target, { tiebreak: ["id"] }),
    finish: (rows) =>
      Array.map(Query.run(window, rows), (row) =>
        Record.filter(row, (_, key) => !key.startsWith(PART)),
      ),
  };
};

/** How `read` answers its narrowed `query`: all in SQL, unless it filters or sorts on an in-memory computed field. */
const planOf = (
  read: Read.Any,
  storage: ReadonlyArray<Storage>,
  computed: Readonly<Record<string, ComputedSql>>,
  query: Query.Query<never>,
  locales: ReadonlyArray<string>,
): Plan => {
  const scope: Scope = { read, storage, locales, alias: aliases() };
  const inSql = Record.filter(computed, (_, name) => Record.has(read.computed, name));
  const source = sourceOf(scope, read.type, "rows", inSql);
  const target = targetOf(scope, read.type, source);
  const filter = query.filter;
  const selection = Record.filter(
    source.fields,
    (_, key) => !key.includes(".") && !Record.has(inSql, key),
  );
  const inMemory = (path: string) => Record.has(read.computed, path) && !Record.has(inSql, path);
  return Array.some(pathsOf(filter), inMemory) ||
    Array.some(query.sort, ({ field }) => inMemory(field))
    ? inMemoryPlan(source, target, selection, filter, query, inMemory)
    : {
        source,
        selection,
        compiled: compileOrDie({ ...query, filter }, target, { tiebreak: ["id"] }),
        finish: (rows) => rows,
      };
};

const run = <Key extends string>(
  read: Read.Any,
  options: Options<Key>,
  query: Query.Query<never>,
  runOptions: Read.ScopedOptions,
): Effect.Effect<ReadonlyArray<Row>, TransientFailure, Key> =>
  Effect.gen(function* () {
    const { source, selection, compiled, finish } = planOf(
      read,
      options.storage,
      options.computed ?? {},
      query,
      runOptions.locales ?? [],
    );
    // SAFETY: `readHandle` yields the database's or the open transaction's select surface.
    const handle = (yield* options.readHandle) as Selector;
    const base = handle
      .select(selection)
      .from(source.from)
      .where(Option.getOrUndefined(compiled.where))
      .orderBy(...compiled.orderBy)
      .offset(compiled.offset);
    const selected = yield* Effect.catch(
      Option.match(compiled.limit, { onNone: () => base, onSome: (limit) => base.limit(limit) }),
      fromDriverError,
    );
    const rows = yield* Effect.forEach(selected, (raw) => rowOf(read, source, raw), {
      concurrency: 1,
    });

    return finish(rows);
  });

/**
 * One read row from a selected one: declared fields decoded, computed fields
 * evaluated, the served locale. The kernel's read port has no error for a row
 * the current schema doesn't decode, so that is a defect here.
 */
const rowOf = (read: Read.Any, source: Source, raw: Row): Effect.Effect<Row> =>
  Effect.map(Effect.orDie(decodeFields(source.schemas, raw)), (fields): Row => {
    const row = {
      id: raw["id"],
      type: raw["type"],
      ...fields,
      ...Record.map(read.computed, (each) => each.compute(fields)),
      ...Record.filter(raw, (_, key) => key.startsWith(PART)),
    };
    return Record.has(source.fields, LOCALE_KEY) && Record.has(read.result.fields, LOCALE_KEY)
      ? {
          ...row,
          [LOCALE_KEY]: Option.map(
            Option.filter(Option.fromNullishOr(raw[LOCALE_KEY]), Predicate.isString),
            (tag) => Locale.Tag.make(tag),
          ),
        }
      : row;
  });
