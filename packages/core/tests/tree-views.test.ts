import { Column, getColumnFromDecoder, is, SQL, sql } from "drizzle-orm";
import {
  getViewConfig,
  integer,
  timestamp,
  type AnyPgColumn,
  PgDialect,
  pgSchema,
  text,
  type PgView,
} from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Order from "effect/Order";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { assert, describe, expect, expectTypeOf, it } from "vite-plus/test";
import { DerivationError, type ColumnBuilders } from "../src/Derive.ts";
import { dbColumn, defineTree } from "../src/Annotation.ts";
import { makeTreeTables, makeTreeViews } from "../src/VersionedChain.ts";
import { bfoTree, frbrTree } from "./fixtures/trees.ts";

/** A key the fixture itself declares, so absence means the fixture is wrong. */
const declared = <A>(record: Readonly<Record<string, A>>, key: string): A =>
  Option.getOrElse(Record.get(record, key), () => assert.fail(`no "${key}" in the fixture`));

const builders = {
  text: (character: string) => text(character),
  integer: (character: string) => integer(character),
} satisfies ColumnBuilders<"text" | "integer">;

const schema = pgSchema("ontology");
const dialect = new PgDialect();

const withSlugRoot = { identityColumns: { slug: text("slug") } };
const frbrTables = makeTreeTables(frbrTree, {
  schema,
  builders,
  root: withSlugRoot,
});
const frbrViews = makeTreeViews(frbrTree, frbrTables, {
  schema,
  branches: { work: true, agent: true },
});

const keysOf = (view: PgView) => Record.keys(getViewConfig(view).selectedFields);
const sqlOf = (view: PgView) => {
  const { query } = getViewConfig(view);
  return query === undefined ? "" : dialect.sqlToQuery(query).sql;
};

describe("makeTreeViews: leaf views", () => {
  it("names one view per leaf, in declaration order", () => {
    expect(Record.keys(frbrViews.leaves)).toEqual([
      "book",
      "essay",
      "edition",
      "person",
      "organisation",
    ]);
    expect(getViewConfig(frbrViews.leaves.book).name).toBe("book_view");
  });

  it("projects the head, the identity extras, every level root-most first, then the timestamps", () => {
    expect(keysOf(frbrViews.leaves.book)).toEqual([
      "id",
      "version",
      "action",
      "slug",
      "title",
      "url",
      "pages",
      "timestamp",
      "createdAt",
    ]);
    expect(keysOf(frbrViews.leaves.edition)).toEqual([
      "id",
      "version",
      "action",
      "slug",
      "format",
      "isbn",
      "printRun",
      "timestamp",
      "createdAt",
    ]);
  });

  it("drives from the leaf's version table, keeps head rows by an anti-join, and INNER JOINs every other level at it", () => {
    const query = sqlOf(frbrViews.leaves.book);
    expect(query).toContain(
      `from "ontology"."book_version" inner join "ontology"."node_version" on`,
    );
    expect(query).toContain(
      `where not exists (select 1 from "ontology"."node_version" "newer" where (("newer"."id" = "ontology"."book_version"."id") and ("newer"."version" > "ontology"."book_version"."version")))`,
    );
    // No grouped head: the head is a primary-key probe, not an aggregate.
    expect(query).not.toContain("max(");
    expect(query).not.toContain("group by");
    // `work` carries columns, so it stays a plain join:
    // an index on `title` can still drive a page.
    expect(query).toContain(
      `inner join "ontology"."work_version" on (("ontology"."book_version"."id" = "ontology"."work_version"."id") and ("ontology"."book_version"."version" = "ontology"."work_version"."version"))`,
    );
    expect(query).toContain(`inner join "ontology"."node_version" "version_zero"`);
    expect(query).not.toContain("left join");
    expect(query).not.toContain("lateral");
  });

  it("moves a level `fenced` names into one inner CROSS JOIN LATERAL (… OFFSET 0) keyed on the driver", () => {
    const views = makeTreeViews(frbrTree, frbrTables, { schema, fenced: ["work"] });
    const query = sqlOf(views.leaves.book);
    // Fenced levels sit outside the planner's join search; the root
    // version, identity and birth rows stay plain joins.
    expect(query).toContain(
      `inner join "ontology"."node" on "ontology"."book_version"."id" = "ontology"."node"."id" cross join lateral (select "title", "url" from "ontology"."work_version" where (("ontology"."book_version"."id" = "ontology"."work_version"."id") and ("ontology"."book_version"."version" = "ontology"."work_version"."version")) offset 0) "tail" inner join "ontology"."node_version" "version_zero"`,
    );
    expect(query).toContain(`"tail"."title", "tail"."url", "ontology"."book_version"."pages"`);
  });

  it("throws DerivationError for a fenced name that is not a marker level", () => {
    Array.forEach(["nope", "book"], (name) => {
      expect(() => makeTreeViews(frbrTree, frbrTables, { schema, fenced: [name] })).toThrow(
        DerivationError,
      );
    });
  });

  it("fences a level with no columns of its own, and its facts, in the tail", () => {
    const query = sqlOf(frbrViews.leaves.edition);
    expect(query).toContain(
      `cross join lateral (select "ontology"."manifestation_format"."format" as "format", "ontology"."manifestation_isbn"."isbn" as "isbn" from "ontology"."manifestation_version" left join "ontology"."manifestation_format" on`,
    );
    expect(query).toContain(
      `left join "ontology"."manifestation_isbn" on (("ontology"."edition_version"."id" = "ontology"."manifestation_isbn"."id") and ("ontology"."edition_version"."version" = "ontology"."manifestation_isbn"."version")) where (("ontology"."edition_version"."id" = "ontology"."manifestation_version"."id") and ("ontology"."edition_version"."version" = "ontology"."manifestation_version"."version")) offset 0) "tail"`,
    );
    expect(query).toContain(`"tail"."format" as "format", "tail"."isbn" as "isbn"`);
  });

  it("throws DerivationError for a root table named like the fenced tail's alias", () => {
    const tree = defineTree({ m: {}, note: { parent: "m", leaf: {} } });
    const tables = makeTreeTables(tree, { schema, builders, root: { identity: "tail" } });
    expect(() => makeTreeViews(tree, tables, { schema })).toThrow(DerivationError);
  });

  it("joins a leaf with nothing above it directly, with no fenced tail", () => {
    const tree = defineTree({ note: { leaf: {} } });
    const views = makeTreeViews(tree, makeTreeTables(tree, { schema, builders }), { schema });
    expect(sqlOf(views.leaves.note)).not.toContain("lateral");
  });

  it("reads base tables only, never another view", () => {
    Array.forEach(Record.values(frbrViews.leaves), (view) => {
      expect(sqlOf(view)).not.toMatch(/_view"/);
    });
  });

  it("types each view's row from the tree", () => {
    type Book = typeof frbrViews.leaves.book.$inferSelect;
    expectTypeOf<keyof Book>().toEqualTypeOf<
      "id" | "version" | "action" | "slug" | "title" | "url" | "pages" | "timestamp" | "createdAt"
    >();
    expectTypeOf<Book["id"]>().toEqualTypeOf<string>();
    expectTypeOf<Book["version"]>().toEqualTypeOf<bigint>();
    expectTypeOf<Book["title"]>().toEqualTypeOf<string>();
    expectTypeOf<Book["pages"]>().toBeNullable();
    expectTypeOf<NonNullable<Book["pages"]>>().toEqualTypeOf<number>();
    expectTypeOf<Book["createdAt"]>().toEqualTypeOf<Date>();
    type Edition = typeof frbrViews.leaves.edition.$inferSelect;
    expectTypeOf<Edition["isbn"]>().toBeNullable();
    expectTypeOf<NonNullable<Edition["isbn"]>>().toEqualTypeOf<string>();
  });

  it("projects ancestor level columns through nested markers", () => {
    const tables = makeTreeTables(bfoTree, { schema, builders });
    const views = makeTreeViews(bfoTree, tables, { schema });
    expect(keysOf(views.leaves.plant)).toEqual([
      "id",
      "version",
      "action",
      "label",
      "mass",
      "species",
      "timestamp",
      "createdAt",
    ]);
    expect(Record.keys(views.branches)).toEqual([]);
  });
});

/** A view selection, as a branch `project` receives it. */
type Columns = Readonly<Record<string, AnyPgColumn | SQL | SQL.Aliased>>;

/** Each leaf's own `label`. */
const projectLabel = (_leaf: string, columns: Columns) => ({
  label: columns["label"] ?? sql`null`.as("label"),
});

/** Each leaf's stable `seenAt`, wrapped. */
const seenAt = (_leaf: string, columns: Columns) => ({
  seen: sql`${columns["seenAt"]}`.as("seen"),
});

/** A computed value decoded with book's `seenAt`, but essay's `title`. */
const decoded = (leaf: string, columns: Columns) => {
  const decoder = columns[leaf === "book" ? "seenAt" : "title"];
  return {
    seen: is(decoder, Column)
      ? sql`coalesce(null)`.mapWith(decoder).as("seen")
      : sql`null`.as("seen"),
  };
};

/** The fail-closed CASE's probe of `level`'s version row at the continuant driver. */
const probe = (level: string) =>
  `exists (select 1 from "ontology"."${level}_version" where (("ontology"."continuant_version"."id" = "ontology"."${level}_version"."id") and ("ontology"."continuant_version"."version" = "ontology"."${level}_version"."version")) offset 0)`;

describe("makeTreeViews: branch views", () => {
  it("drives one SELECT from the marker's version table, projecting its path and `type`", () => {
    const view = frbrViews.branches.work;
    expect(getViewConfig(view).name).toBe("work_view");
    expect(keysOf(view)).toEqual([
      "id",
      "version",
      "action",
      "type",
      "slug",
      "title",
      "url",
      "timestamp",
      "createdAt",
    ]);
    const query = sqlOf(view);
    // One driver, not a union of per-leaf arms.
    expect(query).not.toContain("union all");
    expect(query).toContain(`from "ontology"."work_version" inner join "ontology"."node_version"`);
    expect(query.match(/not exists/g)?.length).toBe(1);
    expect(query).toContain(`("newer"."id" = "ontology"."work_version"."id")`);
    // Nothing below the branch is projected, so no leaf is joined.
    expect(query).not.toContain("left join");
    // Fail closed: a CASE on `type` probes the named leaf's row, in
    // declaration order, and any other `type` (or NULL) is false.
    expect(query).toContain(
      `case "ontology"."node"."type" when 'book' then exists (select 1 from "ontology"."book_version" where (("ontology"."work_version"."id" = "ontology"."book_version"."id") and ("ontology"."work_version"."version" = "ontology"."book_version"."version")) offset 0) when 'essay' then exists (select 1 from "ontology"."essay_version" where (("ontology"."work_version"."id" = "ontology"."essay_version"."id") and ("ontology"."work_version"."version" = "ontology"."essay_version"."version")) offset 0) else false end`,
    );
    type Work = typeof view.$inferSelect;
    expectTypeOf<Work["type"]>().toEqualTypeOf<string>();
    expectTypeOf<Work["title"]>().toEqualTypeOf<string>();
  });

  it("adds a per-leaf projection to every arm (the search union)", () => {
    const views = makeTreeViews(frbrTree, frbrTables, {
      schema,
      branches: {
        work: {
          project: (leaf) => ({ searchText: sql<string>`${leaf}`.as("search_text") }),
        },
      },
    });
    expect(keysOf(views.branches.work).at(-1)).toBe("searchText");
    expectTypeOf<(typeof views.branches.work.$inferSelect)["searchText"]>().toEqualTypeOf<string>();
    // One CASE over the row's `type`, one arm per leaf, under the leaf's alias.
    expect(sqlOf(views.branches.work)).toContain(
      `case "ontology"."node"."type" when 'book' then 'book' when 'essay' then 'essay' end as "search_text"`,
    );
  });

  it("projects a leaf column through a CASE on `type`, under the column's name and decoder", () => {
    const views = makeTreeViews(frbrTree, frbrTables, {
      schema,
      branches: {
        work: {
          project: (leaf, columns) => ({
            note:
              leaf === "book"
                ? declared(columns, "pages")
                : sql`length(${columns.title})`.mapWith(Number).as("pages"),
          }),
        },
      },
    });
    const query = sqlOf(views.branches.work);
    expect(query).toContain(
      `case "ontology"."node"."type" when 'book' then "ontology"."book_version"."pages" when 'essay' then length("ontology"."work_version"."title") end as "pages"`,
    );
    // Only the projected leaf is joined; essay's arm reads the spine.
    expect(query).toContain(`left join "ontology"."book_version"`);
    expect(query).not.toContain(`left join "ontology"."essay_version"`);
    const note = getViewConfig(views.branches.work).selectedFields["note"];
    expect(note).toBeInstanceOf(SQL.Aliased);
    // Decoded as the first leaf's column.
    expect(is(note, SQL.Aliased) ? getColumnFromDecoder(note)?.name : undefined).toBe("pages");
  });

  it("LEFT JOINs a leaf read through a custom SQLWrapper in `project`", () => {
    const views = makeTreeViews(frbrTree, frbrTables, {
      schema,
      branches: {
        work: {
          project: (leaf, columns) => {
            const wrapper = { getSQL: () => sql`${columns["pages"]}` };
            return {
              wrapped: leaf === "book" ? sql`${wrapper}`.as("wrapped") : sql`null`.as("wrapped"),
            };
          },
        },
      },
    });
    const query = sqlOf(views.branches.work);
    expect(query).toContain(`left join "ontology"."book_version"`);
    expect(query).not.toContain(`left join "ontology"."essay_version"`);
    expect(query).toContain(`when 'book' then ("ontology"."book_version"."pages")`);
  });

  it("escapes a leaf name holding a single quote in the CASE literals", () => {
    const tree = defineTree({
      work: {
        columns: { title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }) },
      },
      "o'brien": { parent: "work", leaf: {} },
    });
    const tables = makeTreeTables(tree, { schema, builders });
    const views = makeTreeViews(tree, tables, { schema, branches: { work: true } });
    const query = sqlOf(views.branches.work);
    expect(query).toContain(`when 'o''brien' then exists (`);
    expect(query).not.toContain(`'o'brien'`);
  });

  it("selects a column every leaf projects as itself bare, with no CASE", () => {
    const views = makeTreeViews(frbrTree, frbrTables, {
      schema,
      branches: {
        work: {
          project: (_leaf, columns) => ({ heading: declared(columns, "url") }),
        },
      },
    });
    // The only CASE left is the fail-closed one in the WHERE.
    expect(sqlOf(views.branches.work)).toContain(
      `"version_zero"."timestamp" as "created_at", "ontology"."work_version"."url" from`,
    );
    expect(sqlOf(views.branches.work).match(/case /g)?.length).toBe(1);
  });

  it("keeps a non-column projection's own decoder", () => {
    const views = makeTreeViews(frbrTree, frbrTables, {
      schema,
      branches: {
        work: { project: (leaf) => ({ size: sql`length(${leaf})`.mapWith(Number).as("size") }) },
      },
    });
    const size = getViewConfig(views.branches.work).selectedFields["size"];
    expect(is(size, SQL.Aliased) ? size.sql : undefined).toMatchObject({
      decoder: { mapFromDriverValue: Number },
    });
  });

  it("throws at module load for leaves projecting one key as different SQL types", () => {
    const tree = defineTree({
      work: { columns: { title: textColumn("title") } },
      book: { parent: "work", leaf: { label: textColumn("label") } },
      essay: {
        parent: "work",
        leaf: {
          label: dbColumn(Schema.Finite, { column: "label", pg: "integer", notNull: false }),
        },
      },
    });
    const tables = makeTreeTables(tree, { schema, builders });
    expect(() =>
      makeTreeViews(tree, tables, { schema, branches: { work: { project: projectLabel } } }),
    ).toThrow(DerivationError);
    expect(() =>
      makeTreeViews(tree, tables, { schema, branches: { work: { project: projectLabel } } }),
    ).toThrow(
      /branch "work"'s project returns "label" as integer for "essay" but as text for "book"/,
    );
  });

  it("throws for timestamptz against timestamp, and for a mapWith column of another type", () => {
    const tree = defineTree({
      work: { columns: { title: textColumn("title") } },
      book: { parent: "work", leaf: {} },
      essay: { parent: "work", leaf: {} },
    });
    const tables = makeTreeTables(tree, {
      schema,
      builders,
      levels: {
        book: { stableColumns: { seenAt: timestamp("seen_at", { withTimezone: true }) } },
        essay: { stableColumns: { seenAt: timestamp("seen_at") } },
      },
    });
    expect(() =>
      makeTreeViews(tree, tables, { schema, branches: { work: { project: seenAt } } }),
    ).toThrow(/returns "seen" as timestamp for "essay" but as timestamp with time zone for "book"/);
    expect(() =>
      makeTreeViews(tree, tables, { schema, branches: { work: { project: decoded } } }),
    ).toThrow(/returns "seen" as text for "essay" but as timestamp with time zone for "book"/);
  });

  it("does not compare computed projections that name no column", () => {
    expect(() =>
      makeTreeViews(frbrTree, frbrTables, {
        schema,
        branches: {
          work: {
            project: (leaf) => ({ v: (leaf === "book" ? sql`1` : sql`'x'`).as("v") }),
          },
        },
      }),
    ).not.toThrow();
  });

  it("throws at module load for an unaliased projected expression", () => {
    expect(() =>
      makeTreeViews(frbrTree, frbrTables, {
        schema,
        branches: { work: { project: () => ({ bare: sql`1` }) } },
      }),
    ).toThrow(/branch "work"'s project returns an unaliased expression for "bare"/);
  });

  it("throws at module load for a projection whose columns differ between leaves", () => {
    expect(() =>
      makeTreeViews(frbrTree, frbrTables, {
        schema,
        branches: {
          work: {
            project: (leaf) =>
              leaf === "book" ? { a: sql<string>`'a'`.as("a") } : { b: sql<string>`'b'`.as("b") },
          },
        },
      }),
    ).toThrow(/project returns columns \(b\) for "essay" but \(a\) for "book"/);
  });

  it("joins nothing below the branch, and requires each leaf's markers in its CASE arm", () => {
    const tables = makeTreeTables(bfoTree, { schema, builders });
    const views = makeTreeViews(bfoTree, tables, {
      schema,
      branches: { continuant: true, independent_continuant: true },
    });
    // The selection stops at the branch: no marker or leaf column below it.
    expect(keysOf(views.branches.continuant)).toEqual([
      "id",
      "version",
      "action",
      "type",
      "label",
      "timestamp",
      "createdAt",
    ]);
    const query = sqlOf(views.branches.continuant);
    // Nothing below the branch is projected, so nothing below it is joined;
    // each leaf's CASE arm probes its own path.
    expect(query).not.toContain("left join");
    expect(query).toContain(
      `when 'plant' then ((${probe("independent_continuant")}) and (${probe("material_entity")}) and (${probe("plant")}))`,
    );
    expect(query).toContain(
      `when 'document' then ((${probe("dependent_continuant")}) and (${probe("document")}))`,
    );
    expect(query).toContain(" else false end");
    // Leaves in declaration order.
    const arms = Array.map(["plant", "bed", "document"], (leaf) => query.indexOf(`when '${leaf}'`));
    expect(arms).toEqual(Array.sort(arms, Order.Number));
    expect(Array.every(arms, (arm) => arm > 0)).toBe(true);
    // A nested branch INNER JOINs the levels above it and drives from its own.
    const nested = sqlOf(views.branches.independent_continuant);
    expect(nested).toContain(`from "ontology"."independent_continuant_version" inner join`);
    expect(nested).toContain(`inner join "ontology"."continuant_version"`);
    expect(nested).not.toContain(`"ontology"."document_version"`);
    expect(keysOf(views.branches.independent_continuant)).toEqual(
      keysOf(views.branches.continuant),
    );
  });

  it("throws at module load for a branch naming a leaf", () => {
    expect(() =>
      makeTreeViews(frbrTree, frbrTables, {
        schema,
        branches: { book: true },
      }),
    ).toThrow(/"book", which is not a marker level/);
  });
});

describe("makeTreeViews: a leaf with children", () => {
  const tree = defineTree({
    realm: {},
    party: {
      parent: "realm",
      columns: { handle: dbColumn(Schema.String, { column: "handle", pg: "text", notNull: true }) },
      leaf: {},
    },
    member: {
      parent: "party",
      leaf: { rank: dbColumn(Schema.Finite, { column: "rank", pg: "integer", notNull: false }) },
    },
  });
  const tables = makeTreeTables(tree, { schema, builders });

  it("gets a leaf view, and an arm in the branch view above it", () => {
    const views = makeTreeViews(tree, tables, { schema, branches: { realm: true } });
    expect(Record.keys(views.leaves)).toEqual(["party", "member"]);
    expect(keysOf(views.leaves.party)).toEqual([
      "id",
      "version",
      "action",
      "handle",
      "timestamp",
      "createdAt",
    ]);
    const query = sqlOf(views.branches.realm);
    expect(query).toContain(
      `case "ontology"."node"."type" when 'party' then exists (select 1 from "ontology"."party_version"`,
    );
    expect(query.indexOf("when 'party'")).toBeLessThan(query.indexOf("when 'member'"));
  });

  it("can't take a branch view, whose name its leaf view holds", () => {
    expect(() =>
      makeTreeViews(tree, tables, {
        schema,
        branches: { party: true },
      }),
    ).toThrow(/"party", a leaf with children: its leaf view already takes "party_view"/);
  });
});

describe("makeTreeViews: as-of reads", () => {
  it("bounds the head by version", () => {
    const query = dialect.sqlToQuery(sql`select * from ${frbrViews.asOf("book", { version: 2n })}`);
    // The bound applies to the row itself and inside the anti-join.
    expect(query.sql).toContain(
      `where (("ontology"."node_version"."version" <= $2) and (not exists`,
    );
    expect(query.sql).toContain(`and ("newer"."version" <= $3))`);
    expect(query.sql).toContain(`from "ontology"."book_version" inner join`);
    expect(query.params).toEqual([0n, 2n, 2n]);
  });

  it("bounds the head by time", () => {
    const at = DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"));
    const query = dialect.sqlToQuery(sql`select * from ${frbrViews.asOf("book", { at })}`);
    expect(query.sql).toContain(
      `where (("ontology"."node_version"."timestamp" <= $2) and (not exists`,
    );
    expect(query.sql).toContain(`and ("newer"."timestamp" <= $3))`);
  });

  it("types the subquery's columns as the leaf view's", () => {
    const asOf = frbrViews.asOf("book", { version: 0n });
    expectTypeOf(asOf.pages).not.toBeAny();
    expectTypeOf(asOf.title).not.toBeAny();
  });
});

const textColumn = <const C extends string>(column: C) =>
  dbColumn(Schema.String, { column, pg: "text", notNull: false });

describe("makeTreeViews: a column key two sources share", () => {
  const withSlug = { identityColumns: { slug: text("slug") } };

  it("throws for a level column shadowing an identity column", () => {
    const tree = defineTree({
      work: { columns: { slug: textColumn("work_slug") } },
      book: { parent: "work", leaf: {} },
    });
    const tables = makeTreeTables(tree, { schema, builders, root: withSlug });
    expect(() => makeTreeViews(tree, tables, { schema })).toThrow(DerivationError);
    expect(() => makeTreeViews(tree, tables, { schema })).toThrow(
      /view "book_view" selects "slug" from both root.identityColumns and level "work"/,
    );
  });

  it("throws for a level column shadowing the chain's createdAt", () => {
    const tree = defineTree({
      work: { columns: { title: textColumn("title") } },
      book: { parent: "work", leaf: { createdAt: textColumn("created") } },
    });
    const tables = makeTreeTables(tree, { schema, builders });
    expect(() => makeTreeViews(tree, tables, { schema })).toThrow(
      /selects "createdAt" from both level "book" and the chain's timestamps/,
    );
  });

  it("throws for a branch projection reusing a selected key", () => {
    expect(() =>
      makeTreeViews(frbrTree, frbrTables, {
        schema,
        branches: { work: { project: () => ({ title: sql<string>`'x'`.as("title") }) } },
      }),
    ).toThrow(/view "work_view" selects "title" from both level "work" and project/);
  });

  it("passes once the clash is renamed, or projected under another key", () => {
    const tree = defineTree({
      work: { columns: { workSlug: textColumn("work_slug") } },
      book: { parent: "work", leaf: {} },
    });
    const tables = makeTreeTables(tree, { schema, builders, root: withSlug });
    const views = makeTreeViews(tree, tables, {
      schema,
      branches: { work: { project: () => ({ heading: sql<string>`'x'`.as("heading") }) } },
    });
    expect(keysOf(views.leaves.book)).toEqual([
      "id",
      "version",
      "action",
      "slug",
      "workSlug",
      "timestamp",
      "createdAt",
    ]);
    expect(keysOf(views.branches.work).at(-1)).toBe("heading");
  });
});

describe("makeTreeViews: stable-table columns", () => {
  const tables = makeTreeTables(frbrTree, {
    schema,
    builders,
    root: withSlugRoot,
    levels: {
      agent: { stableColumns: { externalKey: text("external_key") } },
      person: { stableColumns: { wikidataId: text("wikidata_id") } },
    },
  });
  const views = makeTreeViews(frbrTree, tables, {
    schema,
    branches: {
      agent: {
        project: (_leaf, columns) => ({
          key: sql<string>`${columns.externalKey}`.as("key"),
        }),
      },
    },
  });

  it("projects each level's stable columns before its version columns", () => {
    expect(keysOf(views.leaves.person)).toEqual([
      "id",
      "version",
      "action",
      "slug",
      "externalKey",
      "name",
      "wikidataId",
      "born",
      "timestamp",
      "createdAt",
    ]);
    expect(keysOf(views.leaves.organisation)).toEqual([
      "id",
      "version",
      "action",
      "slug",
      "externalKey",
      "name",
      "timestamp",
      "createdAt",
    ]);
  });

  it("INNER JOINs on id the stable table of each level with stable columns, and no other, in the fenced tail", () => {
    const query = sqlOf(views.leaves.person);
    expect(query).toContain(
      `cross join lateral (select "ontology"."agent"."external_key", "ontology"."person"."wikidata_id" from "ontology"."agent" inner join "ontology"."person" on "ontology"."person_version"."id" = "ontology"."person"."id" where "ontology"."person_version"."id" = "ontology"."agent"."id" offset 0) "tail"`,
    );
    expect(sqlOf(views.leaves.book)).toBe(sqlOf(frbrViews.leaves.book));
    expect(query).not.toMatch(/_view"/);
  });

  it("projects a marker's stable columns into its branch view, and hands them to project", () => {
    expect(keysOf(views.branches.agent)).toEqual([
      "id",
      "version",
      "action",
      "type",
      "slug",
      "externalKey",
      "name",
      "timestamp",
      "createdAt",
      "key",
    ]);
    expect(sqlOf(views.branches.agent)).toContain(`"ontology"."agent"."external_key"`);
  });

  it("types the stable columns into the leaf, branch and as-of selections", () => {
    type Person = typeof views.leaves.person.$inferSelect;
    expectTypeOf<Person["wikidataId"]>().toBeNullable();
    expectTypeOf<NonNullable<Person["wikidataId"]>>().toEqualTypeOf<string>();
    expectTypeOf<NonNullable<Person["externalKey"]>>().toEqualTypeOf<string>();
    type Agent = typeof views.branches.agent.$inferSelect;
    expectTypeOf<Agent["externalKey"]>().toBeNullable();
    expectTypeOf<NonNullable<Agent["externalKey"]>>().toEqualTypeOf<string>();
    // A level below the branch's marker projects nothing into it.
    expectTypeOf<"wikidataId" extends keyof Agent ? true : false>().toEqualTypeOf<false>();
    expectTypeOf(views.asOf("person", { version: 0n }).wikidataId).not.toBeAny();
  });

  it("throws for a stable column sharing a key with another source of the view", () => {
    const clashing = makeTreeTables(frbrTree, {
      schema,
      builders,
      root: withSlugRoot,
      levels: { agent: { stableColumns: { born: text("born_text") } } },
    });
    expect(() => makeTreeViews(frbrTree, clashing, { schema })).toThrow(
      /view "person_view" selects "born" from both levels\.agent\.stableColumns and level "person"/,
    );
    const shadowingSlug = makeTreeTables(frbrTree, {
      schema,
      builders,
      root: withSlugRoot,
      levels: { person: { stableColumns: { slug: text("person_slug") } } },
    });
    expect(() => makeTreeViews(frbrTree, shadowingSlug, { schema })).toThrow(
      /selects "slug" from both root.identityColumns and levels\.person\.stableColumns/,
    );
  });
});
