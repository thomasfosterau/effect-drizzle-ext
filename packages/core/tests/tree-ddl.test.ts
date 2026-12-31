import { getTableName, type SQL } from "drizzle-orm";
import {
  getTableConfig,
  getViewConfig,
  integer,
  PgDialect,
  pgSchema,
  text,
  type PgTable,
  type PgView,
} from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as Record from "effect/Record";
import { describe, expect, it } from "vite-plus/test";
import type { ColumnBuilders } from "../src/Derive.ts";
import { makeTreeTables, makeTreeViews } from "../src/VersionedChain.ts";
import { bfoTree, diamondTree, flatTree, frbrTree } from "./fixtures/trees.ts";

const builders = {
  text: (character: string) => text(character),
  integer: (character: string) => integer(character),
} satisfies ColumnBuilders<"text" | "integer">;

const schema = pgSchema("ontology");
const dialect = new PgDialect();

/** A SQL fragment as one line: its text, then its parameters. */
const sqlLine = (fragment: SQL): string => {
  const { sql, params } = dialect.sqlToQuery(fragment);
  return Array.isReadonlyArrayEmpty(params) ? sql : `${sql} -- ${params.map(String).join(", ")}`;
};

const names = (columns: ReadonlyArray<{ readonly name: string }>) =>
  columns.map((column) => column.name).join(", ");

/** One table's DDL-bearing config, as drizzle-kit reads it, one line per item. */
const tableLines = (table: PgTable): ReadonlyArray<string> => {
  const config = getTableConfig(table);
  return [
    `table ${getTableName(table)}`,
    ...Array.map(
      config.columns,
      (column) =>
        `  column ${column.name} ${column.getSQLType()}${column.notNull ? " not null" : ""}`,
    ),
    ...Array.map(
      config.primaryKeys,
      (pk) => `  primary key ${pk.getName()} (${names(pk.columns)})`,
    ),
    ...Array.map(config.foreignKeys, (fk) => {
      const ref = fk.reference();
      return `  foreign key ${fk.getName()} (${names(ref.columns)}) → ${getTableName(ref.foreignTable)} (${names(ref.foreignColumns)}) on update ${fk.onUpdate ?? "no action"} on delete ${fk.onDelete ?? "no action"}`;
    }),
    ...Array.map(
      config.uniqueConstraints,
      (uniqueConstraint) =>
        `  unique ${uniqueConstraint.name} (${names(uniqueConstraint.columns)})`,
    ),
    ...Array.map(config.checks, (check) => `  check ${check.name}: ${sqlLine(check.value)}`),
  ];
};

/** One view's name and SQL. */
const viewLines = (view: PgView): ReadonlyArray<string> => {
  const { name, query } = getViewConfig(view);
  return [`view ${name}`, `  ${query === undefined ? "" : sqlLine(query)}`];
};

/** The tables and views a tree derives, as `makeTreeTables` and `makeTreeViews` key them. */
interface Derived {
  readonly tables: {
    readonly root: { readonly identity: PgTable; readonly version: PgTable };
    readonly levels: Readonly<
      Record<string, { readonly stable: PgTable; readonly version: PgTable }>
    >;
    readonly facts: Readonly<Record<string, Readonly<Record<string, PgTable>>>>;
    readonly keyed: Readonly<Record<string, PgTable>>;
    readonly pointers: Readonly<Record<string, PgTable>>;
  };
  readonly views: {
    readonly leaves: Readonly<Record<string, PgView>>;
    readonly branches: Readonly<Record<string, PgView>>;
    readonly keyed: Readonly<Record<string, PgView>>;
    readonly pointers: Readonly<
      Record<
        string,
        {
          readonly leaves: Readonly<Record<string, PgView>>;
          readonly keyed: Readonly<Record<string, PgView>>;
        }
      >
    >;
  };
}

/** Every derived table's DDL and every view's SQL, in derivation order. */
const ddlOf = ({ tables, views }: Derived): string =>
  [
    ...tableLines(tables.root.identity),
    ...tableLines(tables.root.version),
    ...Array.flatMap(Record.values(tables.levels), ({ stable, version }) => [
      ...tableLines(stable),
      ...tableLines(version),
    ]),
    ...Array.flatMap(Record.values(tables.facts), (facts) =>
      Array.flatMap(Record.values(facts), tableLines),
    ),
    ...Array.flatMap(Record.values(tables.keyed), tableLines),
    ...Array.flatMap(Record.values(tables.pointers), tableLines),
    ...Array.flatMap(Record.values(views.leaves), viewLines),
    ...Array.flatMap(Record.values(views.branches), viewLines),
    ...Array.flatMap(Record.values(views.keyed), viewLines),
    ...Array.flatMap(Record.values(views.pointers), (pointer) => [
      ...Array.flatMap(Record.values(pointer.leaves), viewLines),
      ...Array.flatMap(Record.values(pointer.keyed), viewLines),
    ]),
    "",
  ].join("\n");

const linesWith = (lines: ReadonlyArray<string>, word: string) =>
  Array.filter(lines, (line) => line.startsWith(`  ${word}`));

describe("tree DDL: single-parent trees", () => {
  it("emits the FRBR spine's tables and views unchanged", () => {
    const tables = makeTreeTables(frbrTree, {
      schema,
      builders,
      levels: { agent: { refinable: true } },
      root: { pointers: ["live"] },
    });
    const views = makeTreeViews(frbrTree, tables, {
      schema,
      branches: { work: true, agent: true },
      pointers: { live: ["book", "person"] },
    });
    return expect(ddlOf({ tables, views })).toMatchFileSnapshot(
      "./__snapshots__/tree-ddl.frbr.txt",
    );
  });

  it("emits the BFO branches' tables and views unchanged", () => {
    const tables = makeTreeTables(bfoTree, {
      schema,
      builders,
      levels: { occurrent: { refinable: true } },
    });
    const views = makeTreeViews(bfoTree, tables, {
      schema,
      branches: { continuant: true, material_entity: true, process: true },
    });
    return expect(ddlOf({ tables, views })).toMatchFileSnapshot("./__snapshots__/tree-ddl.bfo.txt");
  });

  it("emits the flat family's tables and views unchanged", () => {
    const tables = makeTreeTables(flatTree, { schema, builders });
    const views = makeTreeViews(flatTree, tables, { schema, branches: { works: true } });
    return expect(ddlOf({ tables, views })).toMatchFileSnapshot(
      "./__snapshots__/tree-ddl.flat.txt",
    );
  });
});

describe("tree DDL: a diamond", () => {
  const tables = makeTreeTables(diamondTree, {
    schema,
    builders,
    levels: { artefact: { refinable: true } },
  });
  const views = makeTreeViews(diamondTree, tables, { schema, branches: { artefact: true } });

  it("arcs a level with two parents to both, the first under the single-parent names", () => {
    expect(tableLines(tables.levels.ebook.stable)).toEqual([
      "table ebook",
      "  column id uuid not null",
      "  column type text not null",
      "  foreign key ebook_id_printed_id_fk (id) → printed (id) on update no action on delete cascade",
      "  foreign key ebook_id_type_fk (id, type) → printed (id, type) on update cascade on delete no action",
      "  foreign key ebook_id_digital_id_fkey (id) → digital (id) on update no action on delete cascade",
      "  foreign key ebook_id_type_digital_fk (id, type) → digital (id, type) on update cascade on delete no action",
      "  unique ebook_id_type_unique (id, type)",
      `  check ebook_type_valid: "ontology"."ebook"."type" IN ($1) -- ebook`,
    ]);
    expect(linesWith(tableLines(tables.levels.ebook.version), "foreign key")).toEqual([
      "  foreign key ebook_version_id_ebook_id_fk (id) → ebook (id) on update cascade on delete cascade",
      "  foreign key ebook_version_printed_version_fk (id, version) → printed_version (id, version) on update no action on delete cascade",
      "  foreign key ebook_version_digital_version_fk (id, version) → digital_version (id, version) on update no action on delete cascade",
    ]);
    expect(linesWith(tableLines(tables.levels.digital.stable), "check")).toEqual([
      `  check digital_type_valid: "ontology"."digital"."type" IN ($1, $2) -- digital, ebook`,
    ]);
  });

  it("joins every level on the leaf's path in its view, and probes both parents in the branch arm", () => {
    const leaf = viewLines(views.leaves.ebook).join("\n");
    expect(leaf).toContain(`inner join "ontology"."printed_version"`);
    expect(leaf).toContain(`inner join "ontology"."digital_version"`);
    expect(leaf).toContain(`inner join "ontology"."artefact_version"`);
    const branch = viewLines(views.branches.artefact).join("\n");
    const ebookArm = branch.slice(
      branch.indexOf("when 'ebook' then"),
      branch.indexOf("else false"),
    );
    expect(ebookArm).toContain(`"ontology"."printed_version"`);
    expect(ebookArm).toContain(`"ontology"."digital_version"`);
    expect(ebookArm).toContain(`"ontology"."ebook_version"`);
  });

  it("emits the whole diamond's tables and views", () =>
    expect(ddlOf({ tables, views })).toMatchFileSnapshot("./__snapshots__/tree-ddl.diamond.txt"));
});
