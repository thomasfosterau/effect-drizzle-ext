/**
 * Canary for the derivation entry: `deriveColumnsWith` builds Drizzle column
 * builders from a `Schema.Struct`'s `dbColumn` annotations, honouring the
 * injected builder registry, notNull / default, the reference-resolver seam,
 * and its failure modes; `deriveCheckConstraintsFrom` /
 * `deriveFieldCheckConstraints` turn numeric bounds into named CHECKs.
 *
 * No database: the builders are materialised into a real `pgTable` and
 * inspected through `getTableConfig` / `PgDialect`.
 *
 * @module tests/derive
 */

import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import type { ColumnBuilderBase } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  boolean,
  getTableConfig,
  integer,
  PgDialect,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { dbColumn } from "../src/Annotation.ts";
import {
  DerivationError,
  deriveCheckConstraintsFrom,
  deriveFieldCheckConstraints,
  deriveColumnsWith,
  type ColumnBuilders,
} from "../src/Derive.ts";

const builders = {
  text: (character: string) => text(character),
  integer: (character: string) => integer(character),
  boolean: (character: string) => boolean(character),
  uuid: (character: string) => uuid(character),
} satisfies ColumnBuilders<"text" | "integer" | "boolean" | "uuid">;

const owner = pgTable("owner", { id: uuid("id").primaryKey() });

const widgetFields = {
  name: dbColumn(Schema.String, { column: "name", pg: "text", notNull: true }),
  size: dbColumn(Schema.Finite, { column: "size", pg: "integer", notNull: false, default: 7 }),
  active: dbColumn(Schema.Boolean, { column: "active", pg: "boolean", notNull: false }),
  note: Schema.String,
};

/** Materialise a set of derived column builders into a real table to inspect the DDL shape. */
const columnsOf = (cols: Readonly<Record<string, ColumnBuilderBase>>) =>
  getTableConfig(pgTable("widget", cols)).columns;

describe("deriveColumnsWith.fromFields", () => {
  it("derives one builder per annotated field, dropping plain ones", () => {
    const derived = deriveColumnsWith(builders).fromFields(widgetFields);
    expect(Array.sort(Record.keys(derived), Order.String)).toEqual(["active", "name", "size"]);
  });

  it("applies notNull and default from the annotation", () => {
    const derived = deriveColumnsWith(builders).fromFields(widgetFields);
    const byName = Record.fromEntries(
      columnsOf(derived).map((pgColumn) => [pgColumn.name, pgColumn]),
    );
    expect(byName.name?.notNull).toBe(true);
    expect(byName.size?.notNull).toBe(false);
    expect(byName.size?.hasDefault).toBe(true);
    expect(byName.size?.default).toBe(7);
    expect(byName.active?.notNull).toBe(false);
  });

  it("types a defaulted column as optional on $inferInsert", () => {
    const table = pgTable(
      "gizmo",
      deriveColumnsWith(builders).fromFields({
        ...widgetFields,
        kind: dbColumn(Schema.String, {
          column: "kind",
          pg: "text",
          notNull: true,
          default: "plain",
        }),
      }),
    );
    type Insert = typeof table.$inferInsert;
    // `name` (NOT NULL, no default) is the only required key: `kind` (NOT NULL
    // with a default) and `size` (nullable with a default) are optional.
    expectTypeOf<{ name: string }>().toExtend<Insert>();
    expectTypeOf<Insert>().toHaveProperty("kind");
    expectTypeOf<NonNullable<Insert["kind"]>>().toEqualTypeOf<string>();
    expectTypeOf<NonNullable<Insert["size"]>>().toEqualTypeOf<number>();
    // A default doesn't change the select type.
    expectTypeOf<(typeof table.$inferSelect)["kind"]>().toEqualTypeOf<string>();
    expect(getTableConfig(table).columns.find((column) => column.name === "kind")?.hasDefault).toBe(
      true,
    );
  });

  it("peels the optional / NullOr wrappers a field applies", () => {
    const derived = deriveColumnsWith(builders).fromFields({
      label: Schema.optional(
        dbColumn(Schema.NullOr(Schema.String), { column: "label", pg: "text", notNull: false }),
      ),
    });
    expect(columnsOf(derived).map((pgColumn) => pgColumn.name)).toEqual(["label"]);
  });

  it("resolves a foreign-key reference via the resolveReference hook", () => {
    const fkFields = {
      ownerId: dbColumn(Schema.String, {
        column: "owner_id",
        pg: "uuid",
        notNull: true,
        references: { table: "owner", column: "id", onDelete: "cascade" },
      }),
    };
    const derive = deriveColumnsWith(builders, {
      resolveReference: (ref) => {
        expect(ref).toEqual({ table: "owner", column: "id", onDelete: "cascade" });
        return () => owner.id;
      },
    });
    expect(columnsOf(derive.fromFields(fkFields)).map((pgColumn) => pgColumn.name)).toContain(
      "owner_id",
    );
    const config = getTableConfig(pgTable("gadget", derive.fromFields(fkFields)));
    expect(config.foreignKeys.length).toBe(1);
    expect(Array.getUnsafe(config.foreignKeys, 0).onDelete).toBe("cascade");
  });

  it("throws a DerivationError when a column names a kind the registry has no builder for", () => {
    // 'json' is a valid `pg` string at this layer (see dbColumn's doc) — the
    // registry rejection is a runtime check, not a compile-time one.
    const badFields = {
      value: dbColumn(Schema.String, { column: "value", pg: "json", notNull: false }),
    };
    expect(() => deriveColumnsWith(builders).fromFields(badFields)).toThrow(
      /no builder registered/,
    );
    expect(() => deriveColumnsWith(builders).fromFields(badFields)).toThrow(DerivationError);
  });

  it("throws a DerivationError when a column declares a reference but no resolver is provided", () => {
    const fkFields = {
      ownerId: dbColumn(Schema.String, {
        column: "owner_id",
        pg: "uuid",
        notNull: true,
        references: { table: "owner", column: "id" },
      }),
    };
    expect(() => deriveColumnsWith(builders).fromFields(fkFields)).toThrow(/no resolveReference/);
    expect(() => deriveColumnsWith(builders).fromFields(fkFields)).toThrow(DerivationError);
    expect(() => deriveColumnsWith(builders).fromFields(fkFields)).toThrow(
      expect.objectContaining({ _tag: "DerivationError" }),
    );
  });
});

describe("deriveColumnsWith.fromMeta", () => {
  it("derives from an already-projected metadata map", () => {
    const derived = deriveColumnsWith(builders).fromMeta({
      title: { column: "title", pg: "text", notNull: true },
    });
    const columns = columnsOf(derived);
    expect(columns.map((column) => column.name)).toEqual(["title"]);
    expect(Array.getUnsafe(columns, 0).notNull).toBe(true);
  });

  it("shares the failure modes with fromFields", () => {
    expect(() =>
      deriveColumnsWith(builders).fromMeta({
        value: { column: "value", pg: "json", notNull: false },
      }),
    ).toThrow(DerivationError);
  });
});

describe("deriveFieldCheckConstraints", () => {
  const boundedFields = {
    count: dbColumn(Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))), {
      column: "count",
      pg: "integer",
      notNull: false,
    }),
    year: dbColumn(Schema.Finite.check(Schema.isBetween({ minimum: -4000, maximum: 2100 })), {
      column: "year",
      pg: "integer",
      notNull: true,
    }),
    ceiling: dbColumn(Schema.NullOr(Schema.Finite.check(Schema.isLessThanOrEqualTo(10))), {
      column: "ceiling",
      pg: "integer",
      notNull: false,
    }),
    floor: dbColumn(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1)), {
      column: "floor",
      pg: "integer",
      notNull: true,
    }),
    strict: dbColumn(Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThan(100)), {
      column: "strict",
      pg: "integer",
      notNull: true,
    }),
    legacy: dbColumn(Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))), {
      column: "legacy_column",
      pg: "integer",
      notNull: false,
      checkName: "bounded_widget_legacy_non_negative",
    }),
    label: dbColumn(Schema.String, { column: "label", pg: "text", notNull: false }),
  };

  /** Materialise the derived checks by building a real table around them. */
  const checksOf = () => {
    const derive = deriveColumnsWith(builders);
    const table = pgTable(
      "bounded_widget",
      derive.fromFields(boundedFields),
      deriveFieldCheckConstraints(boundedFields, "bounded_widget"),
    );
    return getTableConfig(table).checks;
  };

  it("emits one CHECK per bounded column with the canonical name, honouring checkName", () => {
    expect(checksOf().map((check) => check.name)).toEqual([
      "bounded_widget_count_non_negative",
      "bounded_widget_year_range",
      "bounded_widget_ceiling_max",
      "bounded_widget_floor_min",
      "bounded_widget_strict_range",
      "bounded_widget_legacy_non_negative",
    ]);
  });

  it("guards nullable columns with IS NULL OR and renders the bound expressions", () => {
    const dialect = new PgDialect();
    const rendered = checksOf().map((check) => dialect.sqlToQuery(check.value).sql);
    const target = '"bounded_widget"';
    expect(rendered[0]).toBe(`${target}."count" IS NULL OR ${target}."count" >= 0`);
    expect(rendered[1]).toBe(`${target}."year" BETWEEN -4000 AND 2100`);
    expect(rendered[2]).toBe(`${target}."ceiling" IS NULL OR ${target}."ceiling" <= 10`);
    expect(rendered[3]).toBe(`${target}."floor" >= 1`);
    expect(rendered[4]).toBe(`${target}."strict" > 0 AND ${target}."strict" < 100`);
  });

  it("inlines the bound numbers rather than binding them as parameters", () => {
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(Array.getUnsafe(checksOf(), 1).value).params).toEqual([]);
  });

  it("throws a DerivationError when a bounded attribute has no column on the table", () => {
    const constraints = deriveFieldCheckConstraints(boundedFields, "bounded_widget");
    expect(() => constraints({})).toThrow(/no column for it/);
    expect(() => constraints({})).toThrow(DerivationError);
  });
});

describe("deriveFieldCheckConstraints over Schema.OptionFromNullOr", () => {
  const value = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));
  const meta = { column: "rating", pg: "integer", notNull: false } as const;

  /** The rendered CHECKs of a one-column table whose attribute is `schema`. */
  const rendered = (schema: Schema.Top) => {
    const fields = { rating: dbColumn(schema, meta) };
    const table = pgTable(
      "rated",
      deriveColumnsWith(builders).fromFields(fields),
      deriveFieldCheckConstraints(fields, "rated"),
    );
    const dialect = new PgDialect();
    return getTableConfig(table).checks.map((check) => [
      check.name,
      dialect.sqlToQuery(check.value).sql,
    ]);
  };

  it("derives the CHECK the NullOr spelling derives, so switching needs no migration", () => {
    expect(rendered(Schema.OptionFromNullOr(value))).toEqual(rendered(Schema.NullOr(value)));
    expect(rendered(Schema.OptionFromNullOr(value))).toEqual([
      ["rated_rating_range", '"rated"."rating" IS NULL OR "rated"."rating" BETWEEN 1 AND 5'],
    ]);
  });
});

describe("deriveFieldCheckConstraints over Schema.Int", () => {
  const intFields = {
    count: dbColumn(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), {
      column: "count",
      pg: "integer",
      notNull: true,
    }),
    width: dbColumn(
      Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(2147483647)),
      { column: "width", pg: "integer", notNull: true },
    ),
    rank: dbColumn(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })), {
      column: "rank",
      pg: "integer",
      notNull: true,
    }),
    plain: dbColumn(Schema.Int, { column: "plain", pg: "integer", notNull: true }),
  };

  it("derives only the declared bounds, never isInt's safe-integer range", () => {
    const derive = deriveColumnsWith(builders);
    const table = pgTable(
      "int_widget",
      derive.fromFields(intFields),
      deriveFieldCheckConstraints(intFields, "int_widget"),
    );
    const dialect = new PgDialect();
    const target = '"int_widget"';
    expect(
      getTableConfig(table).checks.map((check) => [
        check.name,
        dialect.sqlToQuery(check.value).sql,
      ]),
    ).toEqual([
      ["int_widget_count_non_negative", `${target}."count" >= 0`],
      ["int_widget_width_range", `${target}."width" > 0 AND ${target}."width" <= 2147483647`],
      ["int_widget_rank_range", `${target}."rank" BETWEEN 1 AND 10`],
    ]);
  });
});

describe("deriveCheckConstraintsFrom", () => {
  it("emits nothing for an empty bounds map", () => {
    expect(deriveCheckConstraintsFrom({}, "widget")({})).toEqual([]);
  });

  it("renders an exclusive-minimum-only bound as a bare comparison named min", () => {
    const table = pgTable(
      "gauge",
      { reading: integer("reading").notNull() },
      deriveCheckConstraintsFrom(
        {
          reading: {
            column: { column: "reading", pg: "integer", notNull: true },
            exclusiveMinimum: 5,
          },
        },
        "gauge",
      ),
    );
    const checks = getTableConfig(table).checks;
    expect(checks.map((check) => check.name)).toEqual(["gauge_reading_min"]);
    expect(new PgDialect().sqlToQuery(Array.getUnsafe(checks, 0).value).sql).toBe(
      '"gauge"."reading" > 5',
    );
  });
});

describe("deriveCheckConstraintsFrom over overlapping bounds", () => {
  it("renders the intersection, never BETWEEN past an exclusive bound", () => {
    const fields = {
      score: dbColumn(
        Schema.Finite.check(
          Schema.isGreaterThan(0),
          Schema.isLessThanOrEqualTo(10),
          Schema.isGreaterThanOrEqualTo(-5),
        ),
        { column: "score", pg: "integer", notNull: true },
      ),
    };
    const table = pgTable(
      "overlap",
      deriveColumnsWith(builders).fromFields(fields),
      deriveFieldCheckConstraints(fields, "overlap"),
    );
    const checks = getTableConfig(table).checks;
    expect(
      checks.map((check) => [check.name, new PgDialect().sqlToQuery(check.value).sql]),
    ).toEqual([["overlap_score_range", '"overlap"."score" > 0 AND "overlap"."score" <= 10']]);
  });

  it("narrows hand-written bounds that hold both forms on one side", () => {
    const table = pgTable(
      "gauge",
      { reading: integer("reading").notNull() },
      deriveCheckConstraintsFrom(
        {
          reading: {
            column: { column: "reading", pg: "integer", notNull: true },
            minimum: 5,
            exclusiveMinimum: 0,
            maximum: 9,
          },
        },
        "gauge",
      ),
    );
    expect(
      new PgDialect().sqlToQuery(Array.getUnsafe(getTableConfig(table).checks, 0).value).sql,
    ).toBe('"gauge"."reading" BETWEEN 5 AND 9');
  });
});

describe("type-level precision", () => {
  it("keeps each derived column's builder type (compile-time)", () => {
    const derived = deriveColumnsWith(builders).fromFields(widgetFields);
    // `name` is notNull, so its builder is the `.notNull()` form; `note` is not
    // a column at all and must not appear in the map.
    type Derived = typeof derived;
    const notNull: Derived["name"]["_"]["notNull"] = true;
    const nullable: "notNull" extends keyof Derived["size"]["_"] ? false : true = true;
    const absent: "note" extends keyof Derived ? false : true = true;
    expect([notNull, nullable, absent]).toEqual([true, true, true]);
  });
});
