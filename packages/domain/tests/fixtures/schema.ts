/**
 * The integration suite's tables, in the `domain` schema: a one-leaf
 * version-chain tree (`counter`), the tree `OntologyTree` derives for the
 * `Work` aggregate (`Work`, refinable to `Book`), the open-statement
 * documents, effect-drizzle-ext-pg's outbox, and in the `reads` schema the
 * trees of effect-domain's read conformance fixture. Regenerate `migrations/` with
 * `vp exec drizzle-kit generate --config tests/fixtures/drizzle.config.ts --name <slug>`
 * from this package.
 *
 * @module packages/domain/tests/fixtures/schema
 */

import { dbColumn, defineTree } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import type { ColumnBuilders } from "@thomasfosterau/effect-drizzle-ext/Derive";
import { makeTreeTables, makeTreeViews } from "@thomasfosterau/effect-drizzle-ext/VersionedChain";
import { Aggregate, FieldRole, Ontology, Relationship, Type } from "@thomasfosterau/effect-domain";
import { documentColumns } from "@thomasfosterau/effect-drizzle-ext-pg/Documents";
import { OntologyTree } from "@thomasfosterau/effect-drizzle-ext-domain";
import { outboxColumns, outboxConstraints } from "@thomasfosterau/effect-drizzle-ext-pg/Outbox";
import { sql } from "drizzle-orm";
import { check, integer, pgSchema, text } from "drizzle-orm/pg-core";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Schema from "effect/Schema";

/** The fixture reads a key it never declared. */
class MissingFixtureKey extends Schema.TaggedError<MissingFixtureKey>()("MissingFixtureKey", {
  key: Schema.String,
}) {}

/** A key the fixture itself declares, so absence means the fixture is wrong. */
const declared = <A>(record: Readonly<Record<string, A>>, key: string): A =>
  Option.getOrElse(R.get(record, key), () => {
    throw new MissingFixtureKey({ key });
  });

/** The fixture's own Postgres schema, exported so drizzle-kit creates it. */
export const domain = pgSchema("domain");

export const counterTree = defineTree({
  counter: {
    leaf: {
      title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }),
      count: dbColumn(Schema.Int, { column: "count", pg: "integer", notNull: true }),
    },
  },
});

export const counterTables = makeTreeTables(counterTree, {
  schema: domain,
  builders: {
    text: (column: string) => text(column),
    integer: (column: string) => integer(column),
  } satisfies ColumnBuilders<"text" | "integer">,
  levels: {
    // A constraint the aggregate maps to its own rejection.
    counter: {
      extraConstraints: () => [check("counter_version_count_nonnegative", sql`"count" >= 0`)],
    },
  },
});

export const node = counterTables.root.identity;
export const nodeVersion = counterTables.root.version;
export const counter = counterTables.levels.counter.stable;
export const counterVersion = counterTables.levels.counter.version;

export const outbox = domain.table("outbox", outboxColumns(), outboxConstraints("outbox"));

export const documents = domain.table("document", documentColumns());

// ── The Work aggregate, on its derived tree ─────────────────────────────────

export const Work = Type.make("Work", {
  fields: {
    title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }),
    subtitle: Schema.optionalKey(
      dbColumn(Schema.String, { column: "subtitle", pg: "text", notNull: false }),
    ),
  },
});

export const Book = Type.make("Book", {
  supertypes: [Work],
  fields: { pages: dbColumn(Schema.Int, { column: "pages", pg: "integer", notNull: true }) },
});

export const works = Aggregate.partition(Ontology.make([Work, Book]), { roots: [Work] });

export const workTree = OntologyTree.make({ root: Work, members: works.members(Work) });

export const workTables = makeTreeTables(workTree, {
  schema: domain,
  builders: {
    text: (column: string) => text(column),
    integer: (column: string) => integer(column),
  } satisfies ColumnBuilders<"text" | "integer">,
  root: { identity: "work_node" },
  levels: {
    Work: { refinable: true },
    // A constraint the repository reports as `ConstraintViolated`.
    Book: { extraConstraints: () => [check("book_pages_positive", sql`"pages" > 0`)] },
  },
});

export const workNode = workTables.root.identity;
export const workNodeVersion = workTables.root.version;
const workLevel = declared(workTables.levels, "Work");
const bookLevel = declared(workTables.levels, "Book");
export const work = workLevel.stable;
export const workVersion = workLevel.version;
export const book = bookLevel.stable;
export const bookVersion = bookLevel.version;
