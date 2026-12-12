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
import {
  boolean,
  check,
  doublePrecision,
  integer,
  jsonb,
  pgSchema,
  text,
} from "drizzle-orm/pg-core";
import * as Schema from "effect/Schema";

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
export const work = workTables.levels.Work.stable;
export const workVersion = workTables.levels.Work.version;
export const book = workTables.levels.Book.stable;
export const bookVersion = workTables.levels.Book.version;

// ── The read conformance fixture, on its derived trees ──────────────────────

/**
 * effect-domain's read conformance types (`Testing.readConformance`), stored:
 * the same names and fields, each `dbColumn`-annotated, an `Option` as a
 * nullable column, the address struct as `jsonb` and a many relationship as
 * `text[]`. The reads run over the kernel's own types; the storage is
 * matched by type name and field key.
 */
export const reads = pgSchema("reads");

export const ReadPerson = Type.make("Person", {
  fields: {
    name: dbColumn(Schema.String, { column: "name", pg: "text", notNull: true }),
    nickname: dbColumn(Schema.OptionFromNullOr(Schema.String), {
      column: "nickname",
      pg: "text",
      notNull: false,
    }),
    address: dbColumn(
      Schema.Struct({ city: Schema.String, postcode: Schema.OptionFromNullOr(Schema.String) }),
      { column: "address", pg: "jsonb", notNull: true },
    ),
  },
});

export const ReadWork = Type.make("Work", {
  fields: {
    title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }),
    rating: dbColumn(Schema.Finite, { column: "rating", pg: "double", notNull: true }),
    author: dbColumn(Relationship.one("Person", { inverse: "works" }), {
      column: "author",
      pg: "text",
      notNull: true,
    }),
    publishedAt: dbColumn(Schema.OptionFromNullOr(Schema.Finite), {
      column: "published_at",
      pg: "double",
      notNull: false,
    }),
  },
});

export const ReadArticle = Type.make("Article", {
  supertypes: [ReadWork],
  fields: {
    words: dbColumn(Schema.Finite, { column: "words", pg: "double", notNull: true }),
    cites: dbColumn(Relationship.many("Work", { inverse: "citedBy" }), {
      column: "cites",
      pg: "textArray",
      notNull: true,
    }),
  },
});

export const ReadNotice = Type.make("Notice", {
  fields: {
    headline: FieldRole.translatable(
      dbColumn(Schema.String, { column: "headline", pg: "text", notNull: true }),
    ),
    pinned: dbColumn(Schema.Boolean, { column: "pinned", pg: "boolean", notNull: true }),
  },
});

export const readPartition = Aggregate.partition(
  Ontology.make([ReadPerson, ReadWork, ReadArticle, ReadNotice]),
  { roots: [ReadPerson, ReadWork, ReadNotice] },
);

const readBuilders = {
  text: (column: string) => text(column),
  textArray: (column: string) => text(column).array(),
  integer: (column: string) => integer(column),
  double: (column: string) => doublePrecision(column),
  boolean: (column: string) => boolean(column),
  jsonb: (column: string) => jsonb(column),
} satisfies ColumnBuilders<"text" | "textArray" | "integer" | "double" | "boolean" | "jsonb">;

const storageOf = <const Root extends typeof ReadPerson | typeof ReadWork | typeof ReadNotice>(
  root: Root,
  identity: string,
) => {
  const tree = OntologyTree.make({ root, members: readPartition.members(root) });
  const tables = makeTreeTables(tree, {
    schema: reads,
    builders: readBuilders,
    root: { identity },
  });
  const views = makeTreeViews(tree, tables, { schema: reads });
  return { tree, tables, views };
};

export const personStorage = storageOf(ReadPerson, "person_node");
export const readWorkStorage = storageOf(ReadWork, "work_node");
export const noticeStorage = storageOf(ReadNotice, "notice_node");

// drizzle-kit creates what this module exports: each tree's tables and views.
export const personNode = personStorage.tables.root.identity;
export const personNodeVersion = personStorage.tables.root.version;
export const person = personStorage.tables.levels.Person.stable;
export const personVersion = personStorage.tables.levels.Person.version;
export const personView = personStorage.views.leaves.Person;

export const readWorkNode = readWorkStorage.tables.root.identity;
export const readWorkNodeVersion = readWorkStorage.tables.root.version;
export const readWork = readWorkStorage.tables.levels.Work.stable;
export const readWorkVersion = readWorkStorage.tables.levels.Work.version;
export const article = readWorkStorage.tables.levels.Article.stable;
export const articleVersion = readWorkStorage.tables.levels.Article.version;
export const readWorkView = readWorkStorage.views.leaves.Work;
export const articleView = readWorkStorage.views.leaves.Article;

export const noticeNode = noticeStorage.tables.root.identity;
export const noticeNodeVersion = noticeStorage.tables.root.version;
export const notice = noticeStorage.tables.levels.Notice.stable;
export const noticeVersion = noticeStorage.tables.levels.Notice.version;
export const noticeLocale = noticeStorage.tables.keyed.Notice;
export const noticeView = noticeStorage.views.leaves.Notice;
