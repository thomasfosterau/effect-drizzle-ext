/**
 * A content-addressed document store: JSON documents in a table of the
 * application's own, keyed by the SHA-256 Postgres derives from each
 * document's canonical `jsonb` text, and never rewritten. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/pg/documents.md).
 *
 * @module Documents
 */

import { bytea } from "@thomasfosterau/effect-drizzle-ext/Columns";
import { sql, type AnyRelations, type SQL } from "drizzle-orm";
import { jsonb, type PgTable } from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { PgTransaction } from "./PgDatabase.ts";
import { columnOf as tableColumnOf, type QueryError } from "./internal/table.ts";

/**
 * A document's hash: its SHA-256 as 64 lowercase hex characters, the form
 * {@link makeDocumentStore} reads and writes.
 */
export const DocumentHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).pipe(
  Schema.brand("DocumentHash"),
);

/** A {@link DocumentHash}'s type. */
export type DocumentHash = typeof DocumentHash.Type;

/**
 * The document table's columns: `hash`, the generated
 * `digest(document::text, 'sha256')` and primary key, and `document`, the
 * `jsonb` document. Needs `pgcrypto` (`CREATE EXTENSION pgcrypto`) for
 * `digest`. Build the table in your schema so `drizzle-kit generate`
 * migrates it: `pgTable("document", documentColumns())`.
 */
export const documentColumns = () => ({
  hash: bytea("hash")
    .primaryKey()
    .generatedAlwaysAs(sql`digest(document::text, 'sha256')`),
  document: jsonb("document").notNull(),
});

/**
 * A stored document that no longer decodes under the store's document
 * schema: written under an older schema the current one doesn't accept.
 * Documents are never rewritten, so this is an expected state after a schema
 * change, not a defect. `message` is the formatted issue and `cause` the
 * `SchemaError`.
 */
export class StoredDocumentInvalid extends Schema.TaggedError<
  StoredDocumentInvalid,
  { readonly brand: unique symbol }
>()("StoredDocumentInvalid", {
  hash: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** What `put` answers: the document's hash, and whether this call stored it. */
export interface PutResult {
  readonly hash: DocumentHash;
  readonly inserted: boolean;
}

/** The operations {@link makeDocumentStore} returns. */
export interface DocumentStore<Document, E, I> {
  /**
   * Store a document unless one equal under `jsonb`'s canonical text is
   * stored already; either way, answer its hash. Never rewrites a row. Fails
   * `SchemaError` when the document doesn't encode through the store's
   * schema.
   */
  readonly put: (document: Document) => Effect.Effect<PutResult, E | Schema.SchemaError, I>;
  /**
   * The document a hash names, if stored. Fails {@link StoredDocumentInvalid}
   * when it no longer decodes.
   */
  readonly get: (
    hash: string,
  ) => Effect.Effect<Option.Option<Document>, E | StoredDocumentInvalid, I>;
  /**
   * The stored documents among `hashes`, in one read, by hash. Fails
   * {@link StoredDocumentInvalid} for the first that no longer decodes.
   */
  readonly getMany: (
    hashes: ReadonlyArray<string>,
  ) => Effect.Effect<HashMap.HashMap<DocumentHash, Document>, E | StoredDocumentInvalid, I>;
}

const columnOf = tableColumnOf("makeDocumentStore", "documentColumns");

const isDocumentHash = Schema.is(DocumentHash);
const decodeHash = Schema.decodeEffect(DocumentHash);
const HashRows = Schema.Array(Schema.Struct({ hash: DocumentHash }));
const decodeHashRows = Schema.decodeUnknownEffect(HashRows);

/** The document's JSON text, bound as `jsonb`: Drizzle's encoder writes a JSON `null` as SQL `NULL`. */
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const asJsonb = (text: string): SQL => sql`(${text})::jsonb`;
const hashKey = (hash: DocumentHash): SQL => sql`decode(${hash}, 'hex')`;

/**
 * Bind a document store to a table built from {@link documentColumns}, in
 * the caller's `CurrentTransaction`. `document` is the documents' schema:
 * `put` encodes through it, failing `SchemaError` for a document that
 * doesn't encode, and a stored document that no longer decodes (written
 * under an older schema) fails {@link StoredDocumentInvalid}. A string that is no
 * {@link DocumentHash} names no document, and reads nothing.
 *
 * Throws `DerivationError` at module load for a table without the columns.
 *
 * @example
 * ```ts
 * import { strictEqual } from "node:assert";
 * import { makePgDatabase } from "@thomasfosterau/effect-drizzle-ext-pg/PgDatabase";
 * import { documentColumns, makeDocumentStore } from "@thomasfosterau/effect-drizzle-ext-pg/Documents";
 * import { pgTable } from "drizzle-orm/pg-core";
 * import * as Schema from "effect/Schema";
 *
 * const { CurrentTransaction } = makePgDatabase({ relations: {}, key: "Database" });
 * const documents = pgTable("document", documentColumns());
 * const store = makeDocumentStore({
 *   table: documents,
 *   document: Schema.Struct({ title: Schema.String }),
 *   CurrentTransaction,
 * });
 * strictEqual(typeof store.put, "function");
 * ```
 */
export const makeDocumentStore = <Document, I, Relations extends AnyRelations>(config: {
  readonly table: PgTable;
  readonly document: Schema.Codec<Document, Schema.Json>;
  readonly CurrentTransaction: Context.Service<I, PgTransaction<Relations>>;
}): DocumentStore<Document, QueryError<PgTransaction<Relations>>, I> => {
  const { table, CurrentTransaction } = config;
  const hash = columnOf(table, "hash");
  const document = columnOf(table, "document");
  const hashText = sql<string>`encode(${hash}, 'hex')`;
  const encode = Schema.encodeEffect(config.document);
  const decode = Schema.decodeUnknownEffect(config.document);

  const getMany = Effect.fn("Documents.getMany")(function* (hashes: ReadonlyArray<string>) {
    const valid = Array.dedupe(Array.filter(hashes, isDocumentHash));
    if (!Array.isReadonlyArrayNonEmpty(valid)) return HashMap.empty<DocumentHash, Document>();
    const tx = yield* CurrentTransaction;
    const rows = yield* tx
      .select({ hash: hashText, document })
      .from(table)
      .where(sql`${hash} IN (${sql.join(Array.map(valid, hashKey), sql`, `)})`)
      .limit(valid.length);
    const entries = yield* Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          // The hash is the database's own hex digest.
          const key = yield* Effect.orDie(decodeHash(row.hash));
          const value = yield* Effect.mapError(
            decode(row.document),
            (error) =>
              new StoredDocumentInvalid({ hash: key, message: error.message, cause: error }),
          );

          return [key, value] as const;
        }),
      { concurrency: 1 },
    );

    return HashMap.fromIterable(entries);
  });

  return {
    put: Effect.fn("Documents.put")(function* (value: Document) {
      const tx = yield* CurrentTransaction;
      const json = yield* encode(value);
      const text = yield* encodeJson(json);
      const inserted = yield* tx
        .insert(table)
        .values({ document: asJsonb(text) })
        .onConflictDoNothing()
        .returning({ hash: hashText });
      const fresh = yield* Effect.orDie(decodeHashRows(inserted));
      if (Array.isReadonlyArrayNonEmpty(fresh)) return { hash: fresh[0].hash, inserted: true };
      const seen = yield* tx.execute(
        sql`SELECT encode(digest(${asJsonb(text)}::text, 'sha256'), 'hex') AS hash`,
      );
      const [row] = yield* Effect.orDie(decodeHashRows(seen.rows));
      if (row === undefined) return yield* Effect.die("Documents.put: digest returned no row");

      return { hash: row.hash, inserted: false };
    }),
    get: (key) =>
      Effect.map(getMany([key]), (found) =>
        isDocumentHash(key) ? HashMap.get(found, key) : Option.none(),
      ),
    getMany,
  };
};
