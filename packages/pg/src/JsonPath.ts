/**
 * Generated `jsonb` columns that Postgres derives from another `jsonb` column
 * with a JSON path, their GIN index, and a typed containment predicate that
 * uses it. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/pg/json-path.md).
 *
 * @module JsonPath
 */

import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  index,
  jsonb,
  type AnyPgColumn,
  type ExtraConfigColumn,
  type IndexBuilder,
} from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** What {@link makeJsonPathArray} takes. */
export interface JsonPathArrayOptions<Element extends Schema.Top> {
  /**
   * The SQL/JSON path whose matches become the array, such as
   * `strict $.** ? (@.type == "mention").attrs`. It is inlined into the
   * column's DDL as a string literal, so drizzle-kit sees a fixed expression.
   */
  readonly path: string;
  /** One element of the array: the type {@link JsonPathArray.contains} encodes its value with. */
  readonly element: Element;
}

/** One derived array: its column, its index and its containment predicate. */
export interface JsonPathArray<Element extends Schema.Top> {
  readonly path: string;
  readonly element: Element;
  /**
   * The SQL expression the column stores: `jsonb_path_query_array(source, path)`.
   * Use it to read the same array from a row that has no generated column.
   */
  readonly expression: (source: SQLWrapper) => SQL<ReadonlyArray<Element["Encoded"]>>;
  /**
   * A `jsonb` column `GENERATED ALWAYS AS (jsonb_path_query_array(source, path)) STORED`.
   * `source` is a thunk, so the column can name a sibling column of the
   * table being defined; annotate its return type (`(): AnyPgColumn => table.body`)
   * or TypeScript reports the table as referencing itself.
   */
  readonly column: (
    name: string,
    source: () => AnyPgColumn,
  ) => JsonPathArrayColumn<Element["Encoded"]>;
  /** A GIN index with `jsonb_path_ops` on the generated column, the index {@link contains} uses. */
  readonly index: (name: string, column: ExtraConfigColumn) => IndexBuilder;
  /**
   * `column @> '[value]'`: true when the array holds an element that
   * contains `value`. The value is encoded through the element Schema and
   * bound as a parameter, so a partial element matches every element that
   * has those fields.
   */
  readonly contains: (
    column: SQLWrapper,
    value: Element["Type"],
  ) => Effect.Effect<SQL<boolean>, Schema.SchemaError, Element["EncodingServices"]>;
}

/** `path` as an SQL string literal, cast to `jsonpath`. */
const pathLiteral = (path: string): SQL => sql.raw(`'${path.replaceAll("'", "''")}'::jsonpath`);

const expressionOf = (source: SQLWrapper, path: string): SQL =>
  sql`jsonb_path_query_array(${source}, ${pathLiteral(path)})`;

const generated = <Encoded>(name: string, source: () => AnyPgColumn, path: string) =>
  jsonb(name)
    .$type<ReadonlyArray<Encoded>>()
    .notNull()
    .generatedAlwaysAs((): SQL => expressionOf(source(), path));

/** The column builder {@link JsonPathArray.column} returns. */
export type JsonPathArrayColumn<Encoded> = ReturnType<typeof generated<Encoded>>;

/**
 * Define an array Postgres derives from a `jsonb` column with a JSON path:
 * the generated column, its GIN index and a typed containment predicate,
 * from one path and one element Schema. It knows nothing about what the
 * document is; the path says which values count.
 *
 * The column is `NOT NULL`: `jsonb_path_query_array` answers `[]` when the
 * path matches nothing. A `NULL` source gives a `NULL` array, so derive it
 * from a `NOT NULL` column.
 *
 * @example
 * ```ts
 * import { makeJsonPathArray } from "@thomasfosterau/effect-drizzle-ext-pg/JsonPath";
 * import { jsonb, pgTable, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
 * import * as Schema from "effect/Schema";
 *
 * const Reference = Schema.Struct({ kind: Schema.String, id: Schema.String });
 * const references = makeJsonPathArray({
 *   path: 'strict $.** ? (@.type == "reference").attrs',
 *   element: Reference,
 * });
 *
 * export const notes = pgTable(
 *   "notes",
 *   {
 *     id: uuid("id").primaryKey(),
 *     body: jsonb("body").notNull(),
 *     refs: references.column("refs", (): AnyPgColumn => notes.body),
 *   },
 *   (table) => [references.index("notes_refs_idx", table.refs)],
 * );
 *
 * // db.select().from(notes).where(yield* references.contains(notes.refs, { kind: "note", id }))
 * export const linksTo = (id: string) => references.contains(notes.refs, { kind: "note", id });
 * ```
 */
export const makeJsonPathArray = <Element extends Schema.Top>(
  options: JsonPathArrayOptions<Element>,
): JsonPathArray<Element> => {
  const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(options.element)));
  return {
    path: options.path,
    element: options.element,
    expression: (source) =>
      sql<ReadonlyArray<Element["Encoded"]>>`${expressionOf(source, options.path)}`,
    column: (name, source) => generated<Element["Encoded"]>(name, source, options.path),
    index: (name, column) => index(name).using("gin", column.op("jsonb_path_ops")),
    contains: Effect.fn("JsonPath.contains")(function* (column, value) {
      const json = yield* encode([value]);
      return sql<boolean>`${column} @> ${json}::jsonb`;
    }),
  };
};
