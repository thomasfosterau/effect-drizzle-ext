/**
 * The tables that effect-domain's `SqlDomainStore` keeps what an Alchemy
 * Domain model records in, as Drizzle tables, so drizzle-kit migrates them.
 * The store itself runs on the `PgClient` the database was built on, in its
 * open transaction.
 *
 * @module DomainStore
 */
import {
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  type PgSchema,
  type PgTable,
  type PgTableFn,
} from "drizzle-orm/pg-core";

/**
 * Where the tables live.
 */
export interface Options {
  /** The PostgreSQL schema they are in; `public` by default. */
  readonly schema?: Pick<PgSchema, "table">;
  /** What every table's name starts with, as `SqlDomainStore`'s `prefix`. Default `effect_domain_`. */
  readonly prefix?: string;
}

const address = () => ({
  model: text("model").notNull(),
  source: text("source").notNull(),
  streamKey: text("stream_key").notNull(),
});

/**
 * The four tables of effect-domain's `SqlDomainStore` (0.3 or later), for the
 * application's schema module to export. They have the columns and keys that
 * `SqlDomainStore.createTables` makes, so run one or the other.
 *
 * Provide the store with `SqlDomainStore.layer({ prefix })` over the
 * `PgClient` that the `Database` is built on: its statements then join the
 * transaction `Transaction.layer` opens. For tables in a schema, name it in
 * that `prefix`: `domain.effect_domain_`.
 *
 * @example
 * ```ts
 * import { DomainStore } from "@thomasfosterau/effect-drizzle-ext-domain";
 * import { getTableName } from "drizzle-orm";
 *
 * export const { streams, entries, receipts, consumers } = DomainStore.makeTables();
 * console.log(getTableName(streams)); // "effect_domain_streams"
 * ```
 */
export const makeTables = ({ schema, prefix = "effect_domain_" }: Options = {}) => {
  const table: PgTableFn<PgTable["_"]["schema"]> = schema?.table ?? pgTable;

  return {
    /** Each instance's and view's version, and a view's snapshot. */
    streams: table(
      `${prefix}streams`,
      {
        ...address(),
        revision: integer("revision").notNull(),
        version: integer("version").notNull(),
        snapshot: jsonb("snapshot"),
      },
      (stream) => [primaryKey({ columns: [stream.model, stream.source, stream.streamKey] })],
    ),
    /** The events each stream recorded, in order. */
    entries: table(
      `${prefix}entries`,
      { ...address(), seq: integer("seq").notNull(), entry: jsonb("entry").notNull() },
      (entry) => [primaryKey({ columns: [entry.model, entry.source, entry.streamKey, entry.seq] })],
    ),
    /** The result of each command sent with an id, for its replay. */
    receipts: table(
      `${prefix}receipts`,
      { ...address(), commandId: text("command_id").notNull(), result: jsonb("result").notNull() },
      (receipt) => [
        primaryKey({
          columns: [receipt.model, receipt.source, receipt.streamKey, receipt.commandId],
        }),
      ],
    ),
    /** Each model's views and policies. */
    consumers: table(
      `${prefix}consumers`,
      { model: text("model").notNull(), consumer: text("consumer").notNull() },
      (row) => [primaryKey({ columns: [row.model, row.consumer] })],
    ),
  };
};
