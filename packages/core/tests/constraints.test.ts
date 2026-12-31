/**
 * Canary for the table-level constraint helpers: `enumCheck` renders a literal
 * `IN (...)` CHECK, and `discriminatorConstraintsFor` emits the three
 * constraints that thread a `type` discriminator up a hierarchy — including
 * `CHECK (false)` for a childless level, `ON UPDATE CASCADE` for a refinable
 * branch, and the custom name templates.
 *
 * No database: the constraints are materialised into a real `pgTable` and
 * inspected through `getTableConfig` / `PgDialect`.
 *
 * @module tests/constraints
 */

import * as Array from "effect/Array";
import { describe, expect, it } from "vite-plus/test";
import { getTableConfig, PgDialect, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { enumCheck, discriminatorConstraintsFor } from "../src/Constraints.ts";

const dialect = new PgDialect();

const parent = pgTable("parent", { id: uuid("id").primaryKey(), type: text("type").notNull() });

/** The subtree leaves of a small three-level ontology, plus one childless marker. */
type Level = "root" | "branch" | "leaf" | "marker";
const leaves = (level: Level): ReadonlyArray<string> =>
  ({
    root: ["article", "note"],
    branch: ["article", "note"],
    leaf: ["article"],
    marker: [],
  })[level];

describe("enumCheck", () => {
  it("renders the values as literal SQL text, not bind parameters", () => {
    const table = pgTable("post", { status: text("status") }, (target) => [
      enumCheck("post_status_valid", target.status, ["draft", "published"]),
    ]);
    const checks = getTableConfig(table).checks;
    expect(checks.map((check) => check.name)).toEqual(["post_status_valid"]);
    const query = dialect.sqlToQuery(Array.getUnsafe(checks, 0).value);
    expect(query.sql).toBe(`"post"."status" IN ('draft', 'published')`);
    expect(query.params).toEqual([]);
  });

  it("doubles a single quote so a value stays one literal", () => {
    const table = pgTable("quoted", { status: text("status") }, (target) => [
      enumCheck("quoted_status_valid", target.status, ["o'clock", "x') OR true --"]),
    ]);
    expect(dialect.sqlToQuery(Array.getUnsafe(getTableConfig(table).checks, 0).value).sql).toBe(
      `"quoted"."status" IN ('o''clock', 'x'') OR true --')`,
    );
  });

  it("emits an empty IN list unchanged for an empty vocabulary", () => {
    const table = pgTable("empty", { status: text("status") }, (target) => [
      enumCheck("empty_status_valid", target.status, []),
    ]);
    expect(dialect.sqlToQuery(Array.getUnsafe(getTableConfig(table).checks, 0).value).sql).toBe(
      `"empty"."status" IN ()`,
    );
  });
});

describe("discriminatorConstraintsFor", () => {
  const toolkit = discriminatorConstraintsFor<Level>({ leaves });

  /**
   * Materialise a level's constraints onto a real stable table.
   */
  const tableFor = (level: Level, options?: { readonly refinable?: boolean }) =>
    getTableConfig(
      pgTable("child", { id: uuid("id").primaryKey(), type: text("type").notNull() }, (target) =>
        toolkit.typeConstraints(level, target, parent, options),
      ),
    );

  it("emits UNIQUE(id, type) with the default name", () => {
    const config = tableFor("branch");
    expect(config.uniqueConstraints.map((uniqueConstraint) => uniqueConstraint.name)).toEqual([
      "branch_id_type_unique",
    ]);
    expect(
      Array.getUnsafe(config.uniqueConstraints, 0).columns.map((column) => column.name),
    ).toEqual(["id", "type"]);
  });

  it("emits the composite (id, type) -> parent (id, type) foreign key", () => {
    const config = tableFor("branch");
    expect(config.foreignKeys.length).toBe(1);
    const reference = Array.getUnsafe(config.foreignKeys, 0).reference();
    expect(reference.name).toBe("branch_id_type_fk");
    expect(reference.columns.map((column) => column.name)).toEqual(["id", "type"]);
    expect(reference.foreignColumns.map((foreignColumn) => foreignColumn.name)).toEqual([
      "id",
      "type",
    ]);
    // Drizzle materialises an unspecified referential action as "no action".
    expect(Array.getUnsafe(config.foreignKeys, 0).onUpdate).toBe("no action");
  });

  it("gives the composite FK ON UPDATE CASCADE when the branch is refinable", () => {
    expect(Array.getUnsafe(tableFor("branch", { refinable: true }).foreignKeys, 0).onUpdate).toBe(
      "cascade",
    );
  });

  it("narrows type to the level's subtree leaves, parameterised", () => {
    const checks = tableFor("branch").checks;
    expect(checks.map((check) => check.name)).toEqual(["branch_type_valid"]);
    const query = dialect.sqlToQuery(Array.getUnsafe(checks, 0).value);
    expect(query.sql).toBe(`"child"."type" IN ($1, $2)`);
    expect(query.params).toEqual(["article", "note"]);
  });

  it("pins a leaf level to its own single type", () => {
    const query = dialect.sqlToQuery(Array.getUnsafe(tableFor("leaf").checks, 0).value);
    expect(query.sql).toBe(`"child"."type" IN ($1)`);
    expect(query.params).toEqual(["article"]);
  });

  it("emits CHECK (false) for a childless level rather than an empty IN list", () => {
    const checks = tableFor("marker").checks;
    expect(checks.map((check) => check.name)).toEqual(["marker_type_valid"]);
    expect(dialect.sqlToQuery(Array.getUnsafe(checks, 0).value).sql).toBe("false");
  });

  it("typeUnique takes a plain level name, for a root above the ontology", () => {
    const config = getTableConfig(
      pgTable("node", { id: uuid("id").primaryKey(), type: text("type").notNull() }, (target) => [
        toolkit.typeUnique("node", target),
      ]),
    );
    expect(config.uniqueConstraints.map((uniqueConstraint) => uniqueConstraint.name)).toEqual([
      "node_id_type_unique",
    ]);
    expect(config.checks).toEqual([]);
    expect(config.foreignKeys).toEqual([]);
  });

  it("typeConstraints emits all three, in order", () => {
    const config = tableFor("branch");
    expect(config.uniqueConstraints.length).toBe(1);
    expect(config.foreignKeys.length).toBe(1);
    expect(config.checks.length).toBe(1);
  });

  it("honours custom name templates", () => {
    const custom = discriminatorConstraintsFor<Level>({
      leaves,
      names: {
        unique: (level) => `uq_${level}`,
        parentFk: (level) => `fk_${level}`,
        check: (level) => `ck_${level}`,
      },
    });
    const config = getTableConfig(
      pgTable("child", { id: uuid("id").primaryKey(), type: text("type").notNull() }, (target) =>
        custom.typeConstraints("branch", target, parent),
      ),
    );
    expect(Array.getUnsafe(config.uniqueConstraints, 0).name).toBe("uq_branch");
    expect(Array.getUnsafe(config.foreignKeys, 0).reference().name).toBe("fk_branch");
    expect(Array.getUnsafe(config.checks, 0).name).toBe("ck_branch");
  });

  it("falls back to the default template for a name the options omit", () => {
    const partial = discriminatorConstraintsFor<Level>({
      leaves,
      names: { check: (level) => `ck_${level}` },
    });
    const config = getTableConfig(
      pgTable("child", { id: uuid("id").primaryKey(), type: text("type").notNull() }, (target) =>
        partial.typeConstraints("branch", target, parent),
      ),
    );
    expect(Array.getUnsafe(config.uniqueConstraints, 0).name).toBe("branch_id_type_unique");
    expect(Array.getUnsafe(config.foreignKeys, 0).reference().name).toBe("branch_id_type_fk");
    expect(Array.getUnsafe(config.checks, 0).name).toBe("ck_branch");
  });

  it("typeParentFk declares no referential action unless asked for cascade", () => {
    const config = getTableConfig(
      pgTable("child", { id: uuid("id").primaryKey(), type: text("type").notNull() }, (target) => [
        toolkit.typeParentFk("branch", target, parent),
      ]),
    );
    expect(Array.getUnsafe(config.foreignKeys, 0).onUpdate).toBe("no action");
    expect(Array.getUnsafe(config.foreignKeys, 0).onDelete).toBe("no action");
  });
});
