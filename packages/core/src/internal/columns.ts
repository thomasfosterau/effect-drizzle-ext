/**
 * How a rendered condition reads a column: its decoding column, whether it
 * compares by code point, and the text form an equality test reads. Shared by
 * `./Where` and `./Compile`, so both compare strings and UUIDs alike. Not a
 * published subpath.
 *
 * @module internal/columns
 */
import { Column, is, SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

/** A column a condition reads: a Drizzle column, or an aliased expression a view projects. */
export type ReadColumn = PgColumn | SQL.Aliased;

/** The column a field decodes through: itself, or an aliased expression's `mapWith` column. */
export const decoderOf = (column: ReadColumn): Option.Option<Column> => {
  if (!is(column, SQL.Aliased)) return Option.some(column);
  const decoder = Predicate.hasProperty(column.sql, "decoder") ? column.sql.decoder : undefined;
  return is(decoder, Column) ? Option.some(decoder) : Option.none();
};

/** Whether a column decodes to a string, and so compares and sorts by code point. */
export const isStringColumn = (column: ReadColumn): boolean =>
  Option.exists(decoderOf(column), (decoder) => decoder.dataType.split(" ")[0] === "string");

/** Whether a column is a `uuid`, which an equality or set test reads as text. */
export const isUuidColumn = (column: ReadColumn): boolean =>
  Option.exists(decoderOf(column), (decoder) => decoder.getSQLType() === "uuid");

/** An expression's code-point form: `(x)::text COLLATE "C"`. */
export const codePoint = (expression: SQL | ReadColumn): SQL =>
  sql`(${expression})::text COLLATE "C"`;
