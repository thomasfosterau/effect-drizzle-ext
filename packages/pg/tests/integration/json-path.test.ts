/**
 * `./JsonPath` against PostgreSQL, over a `TEMPORARY` table with the DDL
 * drizzle-kit emits for a generated path array: rows are found by an
 * element, an update of the source recomputes the array, and the
 * containment predicate can use the GIN index.
 *
 * @module packages/pg/tests/integration/json-path
 */

import { eq, sql } from "drizzle-orm";
import { jsonb, pgTable, text, type AnyPgColumn } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";
import { makeJsonPathArray } from "../../src/JsonPath.ts";
import { makePgDatabase } from "../../src/PgDatabase.ts";
import { makeTestTransaction } from "../../src/Testing.ts";
import { integrationLayer } from "./database-url.ts";

const database = makePgDatabase({ relations: {}, key: "Database" });
const { CurrentTransaction } = database;
const { inTestTransaction } = makeTestTransaction(database);

const references = makeJsonPathArray({
  path: 'strict $.** ? (@.type == "reference").attrs',
  element: Schema.Struct({ kind: Schema.String, id: Schema.String }),
});

const docs = pgTable(
  "json_path_spec",
  {
    id: text("id").primaryKey(),
    body: jsonb("body").notNull(),
    refs: references.column("refs", (): AnyPgColumn => docs.body),
  },
  (table) => [references.index("json_path_spec_refs_idx", table.refs)],
);

const reference = (kind: string, id: string) => ({ type: "reference", attrs: { kind, id } });
const doc = (...children: ReadonlyArray<unknown>) => ({
  type: "doc",
  content: [{ type: "paragraph", content: children }],
});

const seed = Effect.fn("jsonPath.seed")(function* () {
  const tx = yield* CurrentTransaction;
  yield* tx.execute(sql`
    CREATE TEMPORARY TABLE json_path_spec (
      id text PRIMARY KEY,
      body jsonb,
      refs jsonb GENERATED ALWAYS AS (${references.expression(sql.identifier("body"))}) STORED NOT NULL
    )`);
  yield* tx.execute(
    sql`CREATE INDEX json_path_spec_refs_idx ON json_path_spec USING gin (refs jsonb_path_ops)`,
  );
  yield* tx.insert(docs).values([
    {
      id: "a",
      body: doc({ type: "text", text: "x", marks: [reference("note", "n1")] }),
    },
    { id: "b", body: doc(reference("entity", "e1"), reference("note", "n2")) },
    { id: "c", body: doc({ type: "text", text: "plain" }) },
  ]);
  yield* tx.execute(sql`INSERT INTO json_path_spec (id, body) VALUES ('d', NULL)`);
});

const run = <A, E>(effect: Effect.Effect<A, E, "Database" | "Database/CurrentTransaction">) =>
  inTestTransaction(Effect.andThen(seed(), effect));

const idsReferencing = Effect.fn("jsonPath.idsReferencing")(function* (kind: string, id: string) {
  const tx = yield* CurrentTransaction;
  const where = yield* references.contains(docs.refs, { kind, id });
  const rows = yield* tx.select({ id: docs.id }).from(docs).where(where).orderBy(docs.id);

  return rows.map((row) => row.id);
});

integrationLayer(database)((it) => {
  describe("makeJsonPathArray", () => {
    it.effect("derives the array and finds rows by an element", () =>
      run(
        Effect.gen(function* () {
          const tx = yield* CurrentTransaction;
          const rows = yield* tx
            .select({ id: docs.id, refs: docs.refs })
            .from(docs)
            .orderBy(docs.id);
          expect(rows).toEqual([
            { id: "a", refs: [{ kind: "note", id: "n1" }] },
            {
              id: "b",
              refs: [
                { kind: "entity", id: "e1" },
                { kind: "note", id: "n2" },
              ],
            },
            { id: "c", refs: [] },
            { id: "d", refs: [] },
          ]);
          expect(yield* idsReferencing("note", "n1")).toEqual(["a"]);
          expect(yield* idsReferencing("entity", "e1")).toEqual(["b"]);
          expect(yield* idsReferencing("note", "e1")).toEqual([]);
        }),
      ),
    );

    it.effect("recomputes the array when the source changes", () =>
      run(
        Effect.gen(function* () {
          const tx = yield* CurrentTransaction;
          yield* tx
            .update(docs)
            .set({ body: doc(reference("note", "n1")) })
            .where(eq(docs.id, "c"));
          yield* tx
            .update(docs)
            .set({ body: doc({ type: "text", text: "unlinked" }) })
            .where(eq(docs.id, "a"));
          expect(yield* idsReferencing("note", "n1")).toEqual(["c"]);
        }),
      ),
    );

    it.effect("can answer the containment from the GIN index", () =>
      run(
        Effect.gen(function* () {
          const tx = yield* CurrentTransaction;
          yield* tx.execute(sql`SET LOCAL enable_seqscan = off`);
          const where = yield* references.contains(docs.refs, { kind: "note", id: "n1" });
          const plan = yield* tx.execute(
            sql`EXPLAIN (FORMAT TEXT) SELECT id FROM json_path_spec WHERE ${where}`,
          );
          expect(plan.rows.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
            "json_path_spec_refs_idx",
          );
        }),
      ),
    );
  });
});
