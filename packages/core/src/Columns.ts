/**
 * Column helpers for Drizzle table definitions this library owns outright:
 * a generic JSONB codec bridging any Effect Schema to `jsonb`, `tsvector`
 * and `bytea` custom types, the `created_at` / `updated_at` timestamp pair
 * every plain table carries, and the hex codec for rendering / parsing
 * `bytea` values without the Node `Buffer` global.
 *
 * @module Columns
 */
import type { EncodingError } from "effect/encoding";
import { Hex } from "effect/encoding";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { customType, timestamp } from "drizzle-orm/pg-core";
import type {
  ConvertCustomConfig,
  PgCustomColumnBuilder,
  PgTimestampBuilder,
  SetHasDefault,
  SetNotNull,
} from "drizzle-orm/pg-core";

/**
 * The JSON text boundary, expressed as a schema rather than the `JSON`
 * global: encoding runs `JSON.stringify` and decoding runs a total
 * `JSON.parse` whose `None` covers a malformed string.
 */
const JsonText = Schema.fromJsonString(Schema.Unknown);
const encodeJsonText = Schema.encodeSync(JsonText);
const decodeJsonText = Schema.decodeUnknownSync(JsonText);

/** Options for {@link jsonbSchema}. */
export interface JsonbSchemaOptions {
  /**
   * Whether the driver hands `jsonb` back as raw JSON text rather than a parsed
   * value. Decided per driver, never per value: a parsed jsonb string such as
   * `"123"` is indistinguishable from the text `123`. Defaults to `false`:
   * node-pg, which `@effect/sql-pg` uses, parses `jsonb`.
   */
  readonly driverReturnsText?: boolean;
}

/**
 * Builds a typed JSONB Drizzle custom type backed by an Effect Schema.
 *
 * Values are stored as PostgreSQL `jsonb`. The schema validates on both
 * read (`fromDriver`) and write (`toDriver`): writing encodes through the
 * schema and then through {@link JsonText}; reading decodes the driver's
 * output through the schema, after parsing it as JSON text only when
 * `driverReturnsText` says the driver doesn't parse `jsonb` itself.
 *
 * Nullable columns are handled transparently — `null` values pass through
 * Drizzle without reaching this codec, so `.nullable()` is not required on
 * `schema`.
 *
 * `schema` is bound to `Schema.Codec<unknown, unknown, never, never>` rather
 * than the wider `Schema.Top`: `toDriver` / `fromDriver` are synchronous
 * Drizzle hooks with no Effect context to satisfy a requirement from, so a
 * schema this codec accepts must already need no services to decode or
 * encode.
 */
export const jsonbSchema =
  <S extends Schema.Codec<unknown, unknown, never, never>>(
    schema: S,
    options?: JsonbSchemaOptions,
  ) =>
  (
    name: string,
  ): PgCustomColumnBuilder<ConvertCustomConfig<{ data: S["Type"]; driverData: unknown }>> => {
    const encode = Schema.encodeSync(schema);
    const decode = Schema.decodeUnknownSync(schema);
    const parseText = options?.driverReturnsText === true;
    return customType<{ data: S["Type"]; driverData: unknown }>({
      dataType() {
        return "jsonb";
      },
      toDriver(value) {
        return encodeJsonText(encode(value));
      },
      fromDriver(value) {
        return decode(parseText && Predicate.isString(value) ? decodeJsonText(value) : value);
      },
    })(name);
  };

/**
 * Custom column type for PostgreSQL `tsvector`.
 *
 * Used for generated full-text search columns. The value is opaque to the
 * consuming application — queries use `sql` template literals for matching.
 */
export const tsvector = (
  name: string,
): PgCustomColumnBuilder<ConvertCustomConfig<{ data: string; driverData: string }>> =>
  customType<{ data: string; driverData: string }>({
    dataType() {
      return "tsvector";
    },
  })(name);

/**
 * Custom column type for PostgreSQL `bytea` (binary data).
 *
 * Typed `Uint8Array` rather than `Buffer` — see {@link byteaToHex} for why
 * the Node global is off-limits here. Both directions are honest about the
 * runtime: `@effect/sql-pg`'s binary `bytea` codec decodes to a `Uint8Array`
 * and encodes any `Uint8Array` (a Node `Buffer` included, as a subclass) as
 * raw bytes, so a plain `Uint8Array` binds identically to a `Buffer`.
 */
export const bytea = (
  name: string,
): PgCustomColumnBuilder<ConvertCustomConfig<{ data: Uint8Array; driverData: Uint8Array }>> =>
  customType<{ data: Uint8Array; driverData: Uint8Array }>({
    dataType() {
      return "bytea";
    },
  })(name);

/**
 * The `created_at` / `updated_at` builder pair {@link timestamps} returns:
 * `timestamptz`, `NOT NULL`, defaulting to `now()`.
 */
export interface TimestampColumns {
  /** `created_at timestamptz NOT NULL DEFAULT now()`. */
  readonly createdAt: SetHasDefault<SetNotNull<PgTimestampBuilder>>;
  /** `updated_at timestamptz NOT NULL DEFAULT now()`. */
  readonly updatedAt: SetHasDefault<SetNotNull<PgTimestampBuilder>>;
}

/**
 * A fresh `created_at` / `updated_at` pair: `timestamptz`, `NOT NULL`,
 * defaulting to `now()`.
 *
 * A factory, never a shared object: Drizzle column builders are
 * **mutable** — `.notNull()` and `.defaultNow()` mutate and return the same
 * builder instance. A module-level constant reused across tables would
 * therefore hand every table the same two builders, and whichever table
 * was declared last would win any later refinement. Calling `timestamps()`
 * per table mints a fresh pair.
 *
 * `updated_at` defaults rather than auto-updates — nothing in Postgres
 * bumps it, the write path does.
 *
 * Spread rather than a base table: Drizzle records a table's columns in
 * declaration order, and that order is what a consumer's `db:generate`
 * emits as the `CREATE TABLE` column order. Spreading at the position two
 * hand-written lines occupied keeps generated SQL byte-identical, so
 * adopting this helper does not move a baseline migration.
 */
export const timestamps = (): TimestampColumns => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Renders a `bytea` value (typically a content hash) as its lowercase hex
 * string, through `effect/encoding`'s `Hex` rather than the Node `Buffer`
 * global, which some runtimes' types degrade to `any` (Cloudflare Workers'
 * `nodejs_compat` is one), leaving every `Buffer.*` call unchecked.
 */
export const byteaToHex = (bytes: Uint8Array): string => Hex.encode(bytes);

/**
 * Decodes a hex string into the `Uint8Array` a `bytea` column binds, the
 * inverse of {@link byteaToHex}, as a `Result`: `Failure` with an
 * `EncodingError` unless `hex` is an even-length run of hex digits (either
 * case).
 *
 * Strict where `Buffer.from(hex, "hex")` is silent: that decodes the leading
 * valid pairs and drops the rest, so a malformed hash quietly becomes a
 * short-but-plausible key that matches no row.
 */
export const decodeHexBytea = (
  hex: string,
): Result.Result<Uint8Array, EncodingError.EncodingError> => Hex.decode(hex);

/**
 * {@link decodeHexBytea} for a hash already validated at the trust boundary:
 * returns the bytes, or throws on a malformed string instead of yielding a
 * silently truncated key.
 *
 * @throws TypeError if `hex` is not an even-length run of hex digits.
 */
export const hexToBytea = (hex: string): Uint8Array =>
  Result.getOrThrowWith(
    decodeHexBytea(hex),
    () => new TypeError(`Expected an even-length hex string, received ${encodeJsonText(hex)}`),
  );
