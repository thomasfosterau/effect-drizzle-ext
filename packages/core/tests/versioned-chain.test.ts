/**
 * Canary for the opt-in versioned-chain interpreter: `makeSubtypeTables` emits
 * the stable + version pair with the composite FK chain (and injected
 * discriminator constraints), and `makeCurrentVersionView` builds the
 * fail-closed current-version view.
 *
 * @module tests/versioned-chain
 */

import { assert, describe, expect, expectTypeOf, it } from "vite-plus/test";
import type { InferSelectModel } from "drizzle-orm";
import { getTableConfig, getViewConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as Record from "effect/Record";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import * as Order from "effect/Order";
import {
  bigint,
  type AnyPgColumn,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type DiscriminatorColumns,
  makeCurrentVersionView,
  makeSubtypeTables,
  type VersionChainEntry,
  type VersionSnapshot,
  versionTimestamps,
} from "../src/VersionedChain.ts";

/** A key the fixture itself declares, so absence means the fixture is wrong. */
const declared = <A>(record: Readonly<Record<string, A>>, key: string): A =>
  Option.getOrElse(Record.get(record, key), () => assert.fail(`no "${key}" in the fixture`));

const app = pgSchema("app");

const node = app.table("node", {
  id: uuid("node_id").primaryKey(),
  slug: text("slug"),
  type: text("type").notNull(),
});
const nodeVersion = app.table("node_version", {
  id: uuid("node_id")
    .notNull()
    .references((): AnyPgColumn => node.id),
  version: bigint("version", { mode: "bigint" }).notNull().default(0n),
  action: text("action").notNull(),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
});
const entity = app.table("entity", {
  id: uuid("id")
    .primaryKey()
    .references((): AnyPgColumn => node.id),
  type: text("type"),
});
const entityVersion = app.table("entity_version", {
  id: uuid("id").notNull(),
  version: bigint("version", { mode: "bigint" }).notNull(),
});
/** An optional 6NF fact table: row-absence at a version encodes NULL, so it's LEFT JOINed. */
const factVersion = app.table("fact_version", {
  id: uuid("id").notNull(),
  version: bigint("version", { mode: "bigint" }).notNull(),
  note: text("note"),
});

interface Discriminator {
  parent: DiscriminatorColumns;
  refinable?: boolean;
}

const defineSubtypeTables = makeSubtypeTables<Discriminator>((level, stable, { parent }) => [
  unique(`${level}_id_type_unique`).on(stable.id, stable.type),
  // reference `parent` so the hook is exercised end-to-end
  unique(`${level}_parent_ref`).on(parent.id),
]);

const currentVersionView = makeCurrentVersionView({
  rootVersion: nodeVersion,
  identity: node,
  merge: { slug: node.slug },
});

describe("makeSubtypeTables", () => {
  it("builds the stable + version pair with the composite FK chain", () => {
    const { stable, version } = defineSubtypeTables(app, {
      name: "widget",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const stableCfg = getTableConfig(stable);
    const versionCfg = getTableConfig(version);
    expect(stableCfg.name).toBe("widget");
    expect(versionCfg.name).toBe("widget_version");
    expect(
      Array.sort(
        stableCfg.columns.map((column) => column.name),
        Order.String,
      ),
    ).toEqual(["id", "type"]);
    expect(
      Array.sort(
        versionCfg.columns.map((column) => column.name),
        Order.String,
      ),
    ).toEqual(["id", "label", "version"]);
    // stable `type` is nullable without a discriminator
    expect(stableCfg.columns.find((column) => column.name === "type")?.notNull).toBe(false);
    // primary key + parent-version FK
    expect(versionCfg.primaryKeys[0]?.getName()).toBe("widget_version_pkey");
    expect(
      versionCfg.foreignKeys.some((fk) => fk.getName() === "widget_version_entity_version_fk"),
    ).toBe(true);
    // ...which cascades on delete, so erasing a node removes the whole chain
    //
    expect(
      versionCfg.foreignKeys.find((fk) => fk.getName() === "widget_version_entity_version_fk")
        ?.onDelete,
    ).toBe("cascade");
    // the stable row's own `id` → parent stable `id` FK — resolving its name
    // forces the lazily-deferred `.references()` callback to run, not just
    // be declared.
    expect(stableCfg.foreignKeys[0]?.getName()).toBe("widget_id_entity_id_fk");
  });

  it("applies the injected discriminator and versionDefault, in canonical names", () => {
    const { stable, version } = defineSubtypeTables(app, {
      name: "gadget",
      parentId: entity.id,
      parentVersion: entityVersion,
      versionDefault: 0n,
      columns: { label: text("label") },
      discriminator: { parent: { id: entity.id, type: entity.type }, refinable: true },
      extraConstraints: (target) => [
        unique("gadget_version_label_unique").on(declared(target, "label")),
      ],
    });
    const stableCfg = getTableConfig(stable);
    const versionCfg = getTableConfig(version);
    // discriminator makes `type` NOT NULL and appends the injected constraints
    expect(stableCfg.columns.find((column) => column.name === "type")?.notNull).toBe(true);
    expect(
      stableCfg.uniqueConstraints.some(
        (uniqueConstraint) => uniqueConstraint.getName() === "gadget_id_type_unique",
      ),
    ).toBe(true);
    // version default + canonical constraint names + extra constraint
    expect(versionCfg.columns.find((column) => column.name === "version")?.hasDefault).toBe(true);
    expect(versionCfg.primaryKeys[0]?.getName()).toBe("gadget_version_pkey");
    expect(
      versionCfg.foreignKeys.some((fk) => fk.getName() === "gadget_version_entity_version_fk"),
    ).toBe(true);
    expect(
      versionCfg.uniqueConstraints.some(
        (uniqueConstraint) => uniqueConstraint.getName() === "gadget_version_label_unique",
      ),
    ).toBe(true);
  });

  // `SubtypeTables` exists so declaration emit can *name* what this builder
  // returns; the hazard is that a future edit keeps it nameable while
  // quietly widening it, which no runtime assertion would catch and which
  // `skipLibCheck: true` would hide in the emitted `.d.ts`. These pin the row
  // types the annotation has to keep producing. They are compile-time
  // assertions — the `expect` is only there to give the block a runtime body.
  it("keeps the annotated return type as precise as the tables it builds", () => {
    const { stable, version } = defineSubtypeTables(app, {
      name: "sprocket",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label"), size: bigint("size", { mode: "bigint" }).notNull() },
    });

    /** Exact type identity, not mutual assignability. */
    type Eq<A, B> =
      (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
    const exact =
      <Expected>() =>
      <Actual>(_: Actual & (Eq<Expected, Actual> extends true ? unknown : never)) => {};

    /*
     * These three assertions restate Drizzle's OWN `$inferSelect` /
     * `$inferInsert` row types, which are what a query actually returns and
     * accepts. `Eq<Expected, Actual>` is exact type identity, so `Option` here
     * would not be a modelling improvement — it would simply stop matching and
     * destroy the regression guard these exist to be.
     */
    // `id` NOT NULL (never `string | null` — a degradation seen before),
    // `type` nullable without a discriminator.
    exact<{ id: string; type: string | null }>()(stable.$inferSelect);
    // Generated key columns keep their nullability, and the caller's own
    // columns keep theirs: `label` nullable, `size` NOT NULL.
    exact<{ id: string; version: bigint; label: string | null; size: bigint }>()(
      version.$inferSelect,
    );
    // `version` has no default here, so it is required on insert.
    // `exactOptionalPropertyTypes` is on, so the optional key's `| undefined`
    // is part of the type and has to be spelled out.
    exact<{ id: string; version: bigint; size: bigint; label?: string | null | undefined }>()(
      version.$inferInsert,
    );

    expect(getTableConfig(version).name).toBe("sprocket_version");
  });

  it("appends stableColumns after id / type and stableConstraints after the discriminator's", () => {
    const { stable } = defineSubtypeTables(app, {
      name: "cog",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: {},
      discriminator: { parent: { id: entity.id, type: entity.type } },
      stableColumns: { serial: text("serial").notNull() },
      stableConstraints: (target) => [unique("cog_serial_unique").on(declared(target, "serial"))],
    });
    const stableCfg = getTableConfig(stable);
    expect(stableCfg.columns.map((column) => column.name)).toEqual(["id", "type", "serial"]);
    expect(
      stableCfg.uniqueConstraints.map((uniqueConstraint) => uniqueConstraint.getName()),
    ).toEqual(["cog_id_type_unique", "cog_parent_ref", "cog_serial_unique"]);
    // `type` stays `string | null` in the type, as `SubtypeStableColumnBuilders`
    // explains; the stable columns keep their own nullability.
    expectTypeOf<typeof stable.$inferSelect>().toEqualTypeOf<{
      id: string;
      type: string | null;
      serial: string;
    }>();
  });

  it("takes stableConstraints without a discriminator", () => {
    const { stable } = defineSubtypeTables(app, {
      name: "pin",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: {},
      stableColumns: { serial: text("serial") },
      stableConstraints: (target) => [unique("pin_serial_unique").on(declared(target, "serial"))],
    });
    expect(
      getTableConfig(stable).uniqueConstraints.map((uniqueConstraint) =>
        uniqueConstraint.getName(),
      ),
    ).toEqual(["pin_serial_unique"]);
  });
});

/** A view's defining query, rendered as Postgres SQL. */
const rendered = (view: Parameters<typeof getViewConfig>[0]): string => {
  const { query } = getViewConfig(view);
  return query === undefined ? "" : new PgDialect().sqlToQuery(query).sql;
};

/** A view's joins in order, each as `<kind> <table>[ <alias>]`. */
const joinsOf = (view: Parameters<typeof getViewConfig>[0]): ReadonlyArray<string> =>
  Array.map(
    globalThis.Array.from(rendered(view).matchAll(/(inner|left) join "app"\."(\w+)"( "\w+")?/g)),
    ([, kind, table, alias]) =>
      `${kind} ${table}${alias === undefined ? "" : alias.replaceAll('"', "")}`,
  );

describe("makeCurrentVersionView", () => {
  it("builds a current-version view merging the identity slug", () => {
    const { version } = defineSubtypeTables(app, {
      name: "sprocket",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const view = currentVersionView(app, "sprocket_view", {
      leaf: version,
      through: [entityVersion],
      on: [entity],
      columns: { id: version.id, action: nodeVersion.action },
    });
    expect(joinsOf(view)).toEqual([
      "inner sprocket_version",
      "inner entity_version",
      "inner entity",
      "inner node",
    ]);
  });

  it("drives from the root version row with no newer version, not a grouped max", () => {
    const { version } = defineSubtypeTables(app, {
      name: "gear",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const view = currentVersionView(app, "gear_view", {
      leaf: version,
      through: [entityVersion],
      columns: { id: version.id, action: nodeVersion.action },
    });
    const sql = rendered(view);
    expect(sql).toContain(`from "app"."node_version" inner join "app"."gear_version" on`);
    expect(sql).toContain(
      `where not exists (select 1 from "app"."node_version" "newer" where (("newer"."node_id" = "app"."node_version"."node_id") and ("newer"."version" > "app"."node_version"."version")))`,
    );
    expect(sql).not.toContain("max(");
    expect(sql).not.toContain("group by");
  });

  it("builds a view LEFT JOINing an optional fact table", () => {
    const { version } = defineSubtypeTables(app, {
      name: "sprocket2",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const view = currentVersionView(app, "sprocket2_view", {
      leaf: version,
      through: [entityVersion],
      optional: [factVersion],
      on: [entity],
      columns: { id: version.id, action: nodeVersion.action, note: factVersion.note },
    });
    expect(joinsOf(view)).toEqual([
      "inner sprocket2_version",
      "inner entity_version",
      "left fact_version",
      "inner entity",
      "inner node",
    ]);
    expect(rendered(view)).toContain(`"app"."fact_version"."note"`);
  });

  it("builds a view with no through / on joins", () => {
    const { version } = defineSubtypeTables(app, {
      name: "cog",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const view = currentVersionView(app, "cog_view", {
      leaf: version,
      columns: { id: version.id, action: nodeVersion.action, timestamp: nodeVersion.timestamp },
    });
    expect(joinsOf(view)).toEqual(["inner cog_version", "inner node"]);
  });

  // A function `merge` additionally joins a `version = 0` alias of
  // `rootVersion` and hands it to the callback — a plain-object
  // `merge` (the two tests above) never adds that join, so a view whose
  // definition must stay byte-identical can opt out just by not
  // passing a function.
  it("builds a view merging a version-zero-derived column via a function merge", () => {
    const currentVersionViewWithCreatedAt = makeCurrentVersionView({
      rootVersion: nodeVersion,
      identity: node,
      merge: (versionZero) => ({ slug: node.slug, createdAt: versionZero.timestamp }),
    });
    const { version } = defineSubtypeTables(app, {
      name: "widget2",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const view = currentVersionViewWithCreatedAt(app, "widget2_view", {
      leaf: version,
      through: [entityVersion],
      on: [entity],
      columns: { id: version.id, action: nodeVersion.action },
    });
    expect(joinsOf(view)).toEqual([
      "inner widget2_version",
      "inner entity_version",
      "inner entity",
      "inner node",
      "inner node_version version_zero",
    ]);
    expect(rendered(view)).toContain(`("version_zero"."version" = 0)`);
  });

  it("refuses a column that merge would shadow", () => {
    const withCreatedAt = makeCurrentVersionView({
      rootVersion: nodeVersion,
      identity: node,
      merge: (versionZero) => ({ createdAt: versionZero.timestamp }),
    });
    const { version } = defineSubtypeTables(app, {
      name: "widget3",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { createdAt: text("created_at") },
    });
    expect(() =>
      withCreatedAt(app, "widget3_view", {
        leaf: version,
        through: [entityVersion],
        on: [entity],
        columns: { id: version.id, createdAt: version.createdAt },
      }),
    ).toThrow(/widget3_view selects "createdAt" from both its columns and merge/);
  });
});

// A consumer reading only the emitted `.d.ts` (not this source file) is what
// the `SubtypeTables` / `CurrentVersionViewResult` annotations exist to keep
// precise — `tests/dist-consumer` is the real gate for that,
// but these type-level checks pin the same shape at the source level so a
// regression here shows up before a `dist/` rebuild is even needed.
describe("dist-consumer-style type checks", () => {
  it("types a subtype version table's generated `id` column concretely, never `any`", () => {
    const { version } = defineSubtypeTables(app, {
      name: "widget3",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    type Id = (typeof version.$inferSelect)["id"];
    // `[Id] extends [string]` (and the reverse) only both hold for `Id`
    // exactly `string` — an unbound `TTableName` widening `Id` to `any` would
    // still satisfy a plain `extends` check one-directionally, so this pins
    // both directions.
    const check: [Id] extends [string] ? ([string] extends [Id] ? true : never) : never = true;
    expect(check).toBe(true);
    expectTypeOf<Id>().toEqualTypeOf<string>();
  });

  it("types a current-version view's explicit column selection concretely, never `any`", () => {
    const { version } = defineSubtypeTables(app, {
      name: "widget4",
      parentId: entity.id,
      parentVersion: entityVersion,
      columns: { label: text("label") },
    });
    const view = currentVersionView(app, "widget4_view", {
      leaf: version,
      through: [entityVersion],
      on: [entity],
      columns: { id: version.id, action: nodeVersion.action },
    });
    type Action = (typeof view.$inferSelect)["action"];
    const check: [Action] extends [string] ? ([string] extends [Action] ? true : never) : never =
      true;
    expect(check).toBe(true);
    expectTypeOf<Action>().toEqualTypeOf<string>();
    // the injected `merge` column (`slug`, nullable on `node`) rides along too.
    expectTypeOf<(typeof view.$inferSelect)["slug"]>().toEqualTypeOf<string | null>();
  });
});

describe("version-chain read shapes", () => {
  it("types an entry over the default action vocabulary", () => {
    expectTypeOf<VersionChainEntry["action"]>().toEqualTypeOf<"create" | "update" | "delete">();
    expectTypeOf<VersionChainEntry<"publish">["action"]>().toEqualTypeOf<"publish">();
  });

  it("carries a hierarchy's extra snapshot facts without knowing them", () => {
    type Snapshot = VersionSnapshot<"create" | "update", { readonly draft?: boolean }>;
    expectTypeOf<Snapshot["draft"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Snapshot["columns"]>().toEqualTypeOf<Readonly<InferSelectModel<PgTable>>>();
    expectTypeOf<Snapshot["version"]>().toEqualTypeOf<bigint>();
  });
});

describe("versionTimestamps", () => {
  const born = DateTime.makeUnsafe("2024-01-01T00:00:00.000Z");
  const edited = DateTime.makeUnsafe("2024-06-01T00:00:00.000Z");

  it("reads createdAt off the birth row and updatedAt off the current version", () => {
    const pair = versionTimestamps({
      timestamp: DateTime.toDateUtc(edited),
      createdAt: DateTime.toDateUtc(born),
    });
    expect(DateTime.Equivalence(pair.createdAt, born)).toBe(true);
    expect(DateTime.Equivalence(pair.updatedAt, edited)).toBe(true);
  });

  it("falls back to the current timestamp for a view with no birth-row merge", () => {
    Array.forEach([undefined, null], (createdAt) => {
      const pair = versionTimestamps({ timestamp: DateTime.toDateUtc(edited), createdAt });
      expect(DateTime.Equivalence(pair.createdAt, edited)).toBe(true);
      expect(DateTime.Equivalence(pair.updatedAt, edited)).toBe(true);
    });
  });

  it("returns DateTime.Utc", () => {
    expectTypeOf(versionTimestamps({ timestamp: DateTime.toDateUtc(edited) })).toEqualTypeOf<{
      readonly createdAt: DateTime.Utc;
      readonly updatedAt: DateTime.Utc;
    }>();
  });
});
