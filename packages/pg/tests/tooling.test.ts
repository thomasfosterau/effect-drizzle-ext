/**
 * The two schema guards (`src/Tooling.ts`), run against the committed fixture
 * chain (`tests/fixtures/`): the fixture passes both, and each failure mode
 * the applications' scripts were written for is reproduced — a schema that
 * drifted from its latest snapshot, a view that selects from a view, a forked
 * / dangling / cyclic snapshot lineage, and a branch whose new migration does
 * not descend from the base head (read out of a scratch git repository).
 *
 * @module packages/pg/tests/tooling
 */

import * as NodeServices from "@effect/platform-node/NodeServices";
import { eq } from "drizzle-orm";
import { text, uuid } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { it } from "@effect/vitest";
import { afterEach, assert, describe, expect, vi } from "vite-plus/test";
import { copyFixtureChain } from "./drizzle-release.ts";
import * as fixtureSchema from "./fixtures/schema.ts";
import {
  checkBaseAncestry,
  checkDagIntegrity,
  checkMigrationDrift,
  checkViewDependencies,
  findHeads,
  findViewEdges,
  MigrationDriftError,
  parseViewDefinitions,
  readBaseMigrations,
  referencesView,
  resolveBaseRef,
  ROOT_SENTINEL_ID,
  type SnapshotEntry,
  ViewDependencyError,
} from "../src/Tooling.ts";

const FIXTURE_MIGRATIONS = `${import.meta.dirname}/fixtures/migrations`;
/** A one-migration chain in the pre-rc.5 full-snapshot format (version `"8"`). */
const FIXTURE_V8_CHAIN = `${import.meta.dirname}/fixtures/v8-chain/migrations`;

const entry = (dir: string, id: string, ...prevIds: string[]): SnapshotEntry => ({
  dir,
  snapshot: { id, prevIds },
});

// ── checkMigrationDrift ──────────────────────────────────────────────────

/** The fixture chain in the installed drizzle-kit's format, in a scratch directory removed when the scope closes. */
const fixtureChain = Effect.fn("fixtureChain")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  yield* copyFixtureChain(FIXTURE_MIGRATIONS, dir);

  return dir;
});

describe("checkMigrationDrift", () => {
  it.live("passes on the committed fixture chain", () =>
    Effect.gen(function* () {
      const report = yield* Effect.scoped(
        Effect.flatMap(fixtureChain(), (migrationsDir) =>
          checkMigrationDrift({ schema: fixtureSchema, migrationsDir }),
        ),
      );
      expect(report).toEqual({ snapshots: 15, baseRef: Option.none() });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reads a full v8 snapshot as the latest state", () =>
    Effect.gen(function* () {
      // The pre-rc.5 format: the widget migration's original snapshot, alone. The
      // fixture schema has moved past it, so a correct read reports real drift,
      // never a contract mismatch.
      const error = yield* Effect.flip(
        checkMigrationDrift({ schema: fixtureSchema, migrationsDir: FIXTURE_V8_CHAIN }),
      );
      expect(error).toBeInstanceOf(MigrationDriftError);
      assert(Schema.is(MigrationDriftError)(error));
      expect(error.issues.join("\n")).toMatch(/Schema drift detected/);
      expect(error.issues.join("\n")).toMatch(
        /ALTER TABLE "fixture"\."widget" ADD COLUMN "retired_at"/,
      );
      expect(error.issues.join("\n")).not.toMatch(/snapshot contract/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports drift when the schema moved past the latest snapshot", () =>
    Effect.gen(function* () {
      const drifted = {
        ...fixtureSchema,
        gadget: fixtureSchema.fixture.table("gadget", { id: uuid("id").primaryKey() }),
      };
      const error = yield* Effect.scoped(
        Effect.flatMap(fixtureChain(), (migrationsDir) =>
          Effect.flip(checkMigrationDrift({ schema: drifted, migrationsDir })),
        ),
      );
      expect(error).toBeInstanceOf(MigrationDriftError);
      assert(Schema.is(MigrationDriftError)(error));
      expect(error.issues).toHaveLength(1);
      expect(error.issues[0]).toMatch(/Schema drift detected/);
      expect(error.issues[0]).toMatch(/20261127054358_diamond-tree\/snapshot\.json/);
      expect(error.issues[0]).toMatch(/CREATE TABLE "fixture"\."gadget"/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports a fork instead of diffing an arbitrary head", () =>
    Effect.gen(function* () {
      const error = yield* Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          yield* fs.copy(FIXTURE_MIGRATIONS, dir, { overwrite: true });
          // A second child of the genesis snapshot: two heads.
          const fork = path.join(dir, "20260925111550_fork");
          yield* fs.makeDirectory(fork);
          yield* fs.writeFileString(
            path.join(fork, "snapshot.json"),
            yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
              version: "8",
              dialect: "postgres",
              id: "11111111-1111-4111-8111-111111111111",
              prevIds: ["0146b7f6-2933-4d88-b8d7-75d7217534ab"],
              ddl: [],
              renames: [],
            }),
          );
          return yield* Effect.flip(
            checkMigrationDrift({ schema: fixtureSchema, migrationsDir: dir }),
          );
        }),
      );
      expect(error).toBeInstanceOf(MigrationDriftError);
      assert(Schema.is(MigrationDriftError)(error));
      expect(error.issues.join("\n")).toMatch(/Expected exactly 1 head .* found 2/);
      expect(error.issues.join("\n")).not.toMatch(/Schema drift detected/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

// ── checkDagIntegrity ────────────────────────────────────────────────────

describe("checkDagIntegrity", () => {
  it("accepts a linear chain rooted at drizzle-kit's sentinel", () => {
    expect(
      checkDagIntegrity([entry("1_a", "a", ROOT_SENTINEL_ID), entry("2_b", "b", "a")]),
    ).toEqual([]);
  });

  it("accepts a fork that a later merge migration reconverges", () => {
    const entries = [
      entry("1_a", "a", ROOT_SENTINEL_ID),
      entry("2_b", "b", "a"),
      entry("2_c", "c", "a"),
      entry("3_d", "d", "b", "c"),
    ];
    expect(findHeads(entries).map((head) => head.dir)).toEqual(["3_d"]);
    expect(checkDagIntegrity(entries)).toEqual([]);
  });

  it("reports an unreconverged fork", () => {
    const issues = checkDagIntegrity([
      entry("1_a", "a", ROOT_SENTINEL_ID),
      entry("2_b", "b", "a"),
      entry("2_c", "c", "a"),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/found 2: 2_b, 2_c/);
  });

  it("reports a duplicate id and a dangling parent", () => {
    const issues = checkDagIntegrity([
      entry("1_a", "a", ROOT_SENTINEL_ID),
      entry("2_a", "a", "a"),
      entry("3_b", "b", "missing"),
    ]).join("\n");
    expect(issues).toMatch(/share an `id`/);
    expect(issues).toMatch(/3_b -> missing/);
  });

  it("reports a cycle, even one isolated from the head", () => {
    const issues = checkDagIntegrity([
      entry("1_a", "a", ROOT_SENTINEL_ID),
      entry("2_x", "x", "y"),
      entry("3_y", "y", "x"),
    ]).join("\n");
    expect(issues).toMatch(/cycle/);
    expect(issues).toMatch(/not reachable from the DAG head/);
  });
});

// ── base ancestry ────────────────────────────────────────────────────────

describe("checkBaseAncestry", () => {
  const base = {
    ref: "origin/trunk",
    dirs: ["1_a"],
    head: Option.some(entry("1_a", "a", ROOT_SENTINEL_ID)),
  };

  it("passes when the new migration descends from the base head", () => {
    expect(
      checkBaseAncestry([entry("1_a", "a", ROOT_SENTINEL_ID), entry("2_b", "b", "a")], base),
    ).toEqual([]);
  });

  it("passes when the branch adds no migration", () => {
    expect(
      checkBaseAncestry([entry("0_z", "z", ROOT_SENTINEL_ID)], { ...base, dirs: ["0_z"] }),
    ).toEqual([]);
  });

  it("fails when the new migration was generated on a checkout predating the base head", () => {
    const issues = checkBaseAncestry(
      [entry("0_z", "z", ROOT_SENTINEL_ID), entry("2_b", "b", "z")],
      {
        ...base,
        dirs: ["0_z", "1_a"],
      },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/2_b were generated on a checkout that predates origin\/trunk/);
  });
});

describe("resolveBaseRef", () => {
  it("prefers MIGRATION_BASE_REF, then origin/$GITHUB_BASE_REF, else none", () => {
    expect(resolveBaseRef({ MIGRATION_BASE_REF: "trunk", GITHUB_BASE_REF: "x" })).toEqual(
      Option.some("trunk"),
    );
    expect(resolveBaseRef({ GITHUB_BASE_REF: "trunk" })).toEqual(Option.some("origin/trunk"));
    expect(resolveBaseRef({})).toEqual(Option.none());
  });
});

/** A scratch repository holding the fixture chain on `trunk`, read back by `readBaseMigrations`. */
const readScratchBase = () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner;
      const repo = yield* fs.makeTempDirectoryScoped();
      const git = (...args: string[]) =>
        spawner.string(
          ChildProcess.make(
            "git",
            ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
            {
              cwd: repo,
              env: { GIT_DIR: undefined, GIT_INDEX_FILE: undefined, GIT_WORK_TREE: undefined },
              extendEnv: true,
            },
          ),
        );
      yield* git("init", "--quiet", "--initial-branch=trunk");
      yield* fs.copy(FIXTURE_MIGRATIONS, path.join(repo, "db", "migrations"));
      yield* git("add", ".");
      yield* git("commit", "--quiet", "-m", "base");
      return yield* readBaseMigrations({
        ref: "trunk",
        migrationsPath: "db/migrations",
        cwd: repo,
      });
    }),
  );

describe("readBaseMigrations", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.live("reads the base's directories and latest snapshot out of git", () =>
    Effect.gen(function* () {
      const base = yield* readScratchBase();
      expect(base.dirs).toEqual([
        "20260925111534_widget",
        "20260925111541_widget-retired-at",
        "20261105002649_ontology-tree",
        "20261107070600_ontology-views",
        "20261107072244_version-fk-cascade",
        "20261107073635_keyed-pointer",
        "20261112063057_person-wikidata-id",
        "20261112160706_view-head-antijoin",
        "20261112163910_collection-branch",
        "20261112164138_branch-view-single-driver",
        "20261112193408_branch-view-case-check",
        "20261112222142_leaf-view-fenced-tail",
        "20261120050207_outbox",
        "20261120133109_refinable-party",
        "20261127054358_diamond-tree",
      ]);
      expect(Option.map(base.head, (h) => h.snapshot.id)).toEqual(
        Option.some("4e9204ea-3549-48b5-a21e-09f49bb0ce0d"),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reads the cwd's repository even when a git hook has exported GIT_DIR", () =>
    Effect.gen(function* () {
      const unhooked = yield* readScratchBase();
      vi.stubEnv("GIT_DIR", "/nonexistent");
      vi.stubEnv("GIT_INDEX_FILE", "/nonexistent/index");
      vi.stubEnv("GIT_WORK_TREE", "/nonexistent");
      const base = yield* readScratchBase();
      expect(base.dirs).toEqual(unhooked.dirs);
      expect(Option.isSome(base.head)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

// ── checkViewDependencies ────────────────────────────────────────────────

describe("checkViewDependencies", () => {
  it.live("passes on the fixture schema's views: the widget view and the tree's twenty-three", () =>
    Effect.gen(function* () {
      expect(yield* checkViewDependencies({ schema: fixtureSchema })).toEqual({
        viewCount: 24,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("fails on a view that selects from another view", () =>
    Effect.gen(function* () {
      const { fixture, widget, widgetView } = fixtureSchema;
      const layered = {
        ...fixtureSchema,
        label: fixture.table("label", { id: uuid("id").primaryKey(), text: text("text") }),
        labelledView: fixture
          .view("labelled_view")
          .as((qb) =>
            qb
              .select({ id: widgetView.id, slug: widgetView.slug })
              .from(widgetView)
              .innerJoin(widget, eq(widget.id, widgetView.id)),
          ),
      };
      const error = yield* Effect.flip(checkViewDependencies({ schema: layered }));
      expect(error).toBeInstanceOf(ViewDependencyError);
      assert(Schema.is(ViewDependencyError)(error));
      expect(error.edges).toEqual([{ from: "fixture.labelled_view", to: "fixture.widget_view" }]);
      expect(error.message).toMatch(/fixture\.labelled_view selects from fixture\.widget_view/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("view definition parsing", () => {
  const views = parseViewDefinitions([
    'CREATE TABLE "app"."t" (x int);',
    'CREATE VIEW "app"."a_view" AS (select * from "app"."t");',
    'CREATE MATERIALIZED VIEW "b_view" AS (select * from app.a_view);',
    'CREATE VIEW "app"."c_view" AS (select * from (select 1) a_view);',
  ]);

  it("reads schema-qualified, public and materialized views", () => {
    expect(views.map((view) => `${view.schema}.${view.name}`)).toEqual([
      "app.a_view",
      "public.b_view",
      "app.c_view",
    ]);
  });

  it("matches quoted and bare qualified references, never an unqualified alias", () => {
    const [firstViewDefinition, secondViewDefinition, thirdViewDefinition] = views;
    assert(
      firstViewDefinition !== undefined &&
        secondViewDefinition !== undefined &&
        thirdViewDefinition !== undefined,
      "three views",
    );
    expect(referencesView(secondViewDefinition, firstViewDefinition)).toBe(true);
    expect(referencesView(thirdViewDefinition, firstViewDefinition)).toBe(false);
    expect(referencesView(firstViewDefinition, firstViewDefinition)).toBe(false);
    expect(
      findViewEdges(views).map((viewEdge) => `${viewEdge.from.name}->${viewEdge.to.name}`),
    ).toEqual(["b_view->a_view"]);
  });
});
