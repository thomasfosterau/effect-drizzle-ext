/**
 * The installed drizzle-orm and drizzle-kit releases, so one suite runs
 * against each release the packages support (1.0.0-rc.5 and rc.6).
 *
 * @module packages/pg/tests/drizzle-release
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    bin: Schema.Struct({ "drizzle-kit": Schema.String }).pipe(Schema.optionalKey),
  }),
);

/** The package root of `name`: both drizzle packages resolve to an entry at their root. */
const rootOf = Effect.fnUntraced(function* (name: string) {
  const path = yield* Path.Path;

  return path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve(name))));
});

const packageOf = Effect.fn("packageOf")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* rootOf(name);
  const manifest = yield* Schema.decodeEffect(PackageJson)(
    yield* fs.readFileString(path.join(root, "package.json")),
  );

  return { root, ...manifest };
});

const isRc5 = (version: string): boolean => version.startsWith("1.0.0-rc.5");

/** drizzle-orm rc.5 selects the types the binary protocol breaks as `::text`; rc.6 leaves them to the driver. */
export const ormCastsBinaryReads = Effect.map(packageOf("drizzle-orm"), ({ version }) =>
  isRc5(version),
);

/**
 * drizzle-kit's own bin (`bin.cjs` in rc.5, `bin.js` in rc.6), run with this
 * Node: the package has no `.bin` of its own under pnpm's hoisting.
 */
export const drizzleKitCommand = Effect.fn("drizzleKitCommand")(function* () {
  const path = yield* Path.Path;
  const kit = yield* packageOf("drizzle-kit");

  return [process.execPath, path.join(kit.root, kit.bin?.["drizzle-kit"] ?? "bin.js")] as const;
});

const DdlRow = Schema.Record(Schema.String, Schema.Unknown);
type DdlRow = typeof DdlRow.Type;

const Delta = Schema.StructWithRest(
  Schema.Struct({ op: Schema.String, row: Schema.optionalKey(DdlRow) }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
type Delta = typeof Delta.Type;

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const;

/** A chain snapshot: a `base` holds the whole DDL, a `diff` the deltas over its parents. */
const ChainSnapshot = Schema.fromJsonString(
  Schema.Union([
    Schema.StructWithRest(
      Schema.Struct({
        type: Schema.Literal("base"),
        version: Schema.String,
        ddl: Schema.Array(DdlRow),
      }),
      Rest,
    ),
    Schema.StructWithRest(
      Schema.Struct({
        type: Schema.Literal("diff"),
        version: Schema.String,
        deltas: Schema.Array(Delta),
      }),
      Rest,
    ),
  ]),
);
type ChainSnapshot = typeof ChainSnapshot.Type;

/** rc.5's index rows carry `concurrently`, which `drizzle-kit up` drops on the way to v10. */
const withConcurrently = (row: DdlRow): DdlRow =>
  row["entityType"] === "indexes" ? { ...row, concurrently: false } : row;

const toV9Delta = (delta: Delta): Delta =>
  delta.op === "create" && delta.row !== undefined
    ? { ...delta, row: withConcurrently(delta.row) }
    : delta;

const toV9 = (snapshot: ChainSnapshot): ChainSnapshot =>
  snapshot.type === "base"
    ? { ...snapshot, version: "9", ddl: Array.map(snapshot.ddl, withConcurrently) }
    : { ...snapshot, version: "9", deltas: Array.map(snapshot.deltas, toV9Delta) };

/**
 * The committed fixture chain (v10, as rc.6 writes it) copied to `to` in the
 * format the installed drizzle-kit reads: as-is under rc.6, and rewritten to
 * v9 under rc.5, the inverse of `drizzle-kit up`.
 */
export const copyFixtureChain = Effect.fn("copyFixtureChain")(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.copy(from, to, { overwrite: true });
  const kit = yield* packageOf("drizzle-kit");
  if (!isRc5(kit.version)) return;
  const files = Array.filter(yield* fs.readDirectory(to, { recursive: true }), (file) =>
    file.endsWith("snapshot.json"),
  );
  yield* Effect.forEach(
    files,
    Effect.fnUntraced(function* (file) {
      const target = path.join(to, file);
      const snapshot = yield* Schema.decodeEffect(ChainSnapshot)(yield* fs.readFileString(target));
      yield* fs.writeFileString(target, yield* Schema.encodeEffect(ChainSnapshot)(toV9(snapshot)));
    }),
    { concurrency: "unbounded", discard: true },
  );
});
