/**
 * `./JsonPath` without a database: the DDL drizzle-kit emits for the
 * generated column and its index, the quoting of the inlined path, and the
 * containment predicate's encoding.
 *
 * @module packages/pg/tests/JsonPath
 */

import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres";
import { jsonb, PgDialect, pgTable, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import { makeJsonPathArray } from "../src/JsonPath.ts";

const Reference = Schema.Struct({ kind: Schema.String, id: Schema.String });
const references = makeJsonPathArray({
  path: `strict $.** ? (@.type == "reference" && @.label != "it's").attrs`,
  element: Reference,
});

const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey(),
    body: jsonb("body").notNull(),
    refs: references.column("refs", (): AnyPgColumn => notes.body),
  },
  (table) => [references.index("notes_refs_idx", table.refs)],
);

const dialect = new PgDialect();

describe("makeJsonPathArray", () => {
  it.effect("emits the generated column and its GIN index", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() => generateDrizzleJson({}));
      const after = yield* Effect.promise(() => generateDrizzleJson({ notes }));
      const statements = yield* Effect.promise(() => generateMigration(before, after));
      const ddl = statements.join("\n");
      expect(ddl).toContain(
        `"refs" jsonb GENERATED ALWAYS AS (coalesce(jsonb_path_query_array("notes"."body", 'strict $.** ? (@.type == "reference" && @.label != "it''s").attrs'::jsonpath), '[]'::jsonb)) STORED NOT NULL`,
      );
      expect(ddl).toContain(
        `CREATE INDEX "notes_refs_idx" ON "notes" USING gin ("refs" jsonb_path_ops);`,
      );
    }),
  );

  it.effect("binds the encoded element as a one-element jsonb array", () =>
    Effect.gen(function* () {
      const predicate = yield* references.contains(notes.refs, { kind: "note", id: "n1" });
      expect(dialect.sqlToQuery(predicate)).toEqual({
        sql: `"notes"."refs" @> $1::jsonb`,
        params: [`[{"kind":"note","id":"n1"}]`],
      });
    }),
  );

  it("reads the same array from any jsonb expression", () => {
    expect(dialect.sqlToQuery(references.expression(notes.body)).sql).toBe(
      `coalesce(jsonb_path_query_array("notes"."body", 'strict $.** ? (@.type == "reference" && @.label != "it''s").attrs'::jsonpath), '[]'::jsonb)`,
    );
  });
});
