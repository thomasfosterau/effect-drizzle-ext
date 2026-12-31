/**
 * Ephemeral test-database provisioning: an explicit URL, else a reachable local
 * server, else a Testcontainers container. Re-exported from `./Testing`. See
 * the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/pg/testing.md).
 *
 * @module internal/provisioning
 */

import * as PgClient from "@effect/sql-pg/PgClient";
import { Digest } from "effect/crypto";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Option from "effect/Option";
import type { PlatformError } from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type { SqlError } from "effect/sql/SqlError";
import { applyMigrations, type MigrationError } from "../Migrations.ts";

/**
 * An environment record — the shape of `process.env`.
 *
 * @deprecated Supply settings through a `ConfigProvider` instead (the default
 * reads `process.env`); see {@link DatabaseSourceOptions.env}.
 */
export type ResolutionEnvironment = Readonly<NodeJS.ProcessEnv>;

/** How long one connection attempt against the admin database may take. */
const CONNECT_TIMEOUT = Duration.seconds(10);

/** Where a local server is expected: the standard `PG*` variables, with their defaults applied. */
export interface TestServer {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: Option.Option<Redacted.Redacted<string>>;
  /** Was any `PG*` variable set, as opposed to the loopback default? */
  readonly explicit: boolean;
}

/** The test-database settings, read from the current `ConfigProvider`. */
export interface TestDatabaseSettings {
  /** `DATABASE_URL_TEST`, else `DATABASE_URL`: an already-migrated database. */
  readonly explicitUrl: Option.Option<Redacted.Redacted<string>>;
  readonly server: TestServer;
}

/**
 * The settings {@link resolveDatabaseSource} reads: `DATABASE_URL_TEST` /
 * `DATABASE_URL` as `Redacted`, and `PGHOST` / `PGPORT` / `PGUSER` /
 * `PGPASSWORD` defaulting to a trust-auth `postgres@127.0.0.1:5432`. Empty
 * values count as unset.
 */
export const TestDatabaseConfig: Config.Config<TestDatabaseSettings> = Config.all({
  explicitUrl: Config.option(
    Config.Redacted("DATABASE_URL_TEST").pipe(Config.orElse(() => Config.Redacted("DATABASE_URL"))),
  ),
  host: Config.option(Config.String("PGHOST")),
  port: Config.option(Config.Port("PGPORT")),
  user: Config.option(Config.String("PGUSER")),
  password: Config.option(Config.Redacted("PGPASSWORD")),
}).pipe(
  Config.map(({ explicitUrl, host, port, user, password }) => ({
    explicitUrl,
    server: {
      host: Option.getOrElse(host, () => "127.0.0.1"),
      port: Option.getOrElse(port, () => 5432),
      user: Option.getOrElse(user, () => "postgres"),
      password,
      explicit: Array.some([host, port, user, password], (value: Option.Option<unknown>) =>
        Option.isSome(value),
      ),
    },
  })),
);

/** The connection URL for `database` on `server`. */
export const connectionUrl = (server: TestServer, database: string): Redacted.Redacted<string> => {
  const auth = Option.match(server.password, {
    onNone: () => server.user,
    onSome: (password) => `${server.user}:${encodeURIComponent(Redacted.value(password))}`,
  });
  return Redacted.make(`postgresql://${auth}@${server.host}:${server.port}/${database}`);
};

/** `user@host:port` — the configured server, printable (no password). */
const serverLabel = (server: TestServer): string => `${server.user}@${server.host}:${server.port}`;

/** A database-name prefix is spliced into DDL unquoted-safe, so it is restricted to an identifier. */
const DATABASE_PREFIX = /^[a-z_][a-z0-9_]*$/;

/** The prefix is not a lower-case SQL identifier. */
export class InvalidDatabasePrefix extends Schema.TaggedError<InvalidDatabasePrefix>()(
  "InvalidDatabasePrefix",
  { prefix: Schema.String },
) {
  override get message(): string {
    return `database-name prefix '${this.prefix}' must match ${DATABASE_PREFIX.source}`;
  }
}

/**
 * The deterministic per-checkout database name
 * `<prefix>_test_<sha256(migrationsDir)[:8]>`: concurrent runs from different
 * worktrees never collide, and a stale database self-heals on the next run.
 */
export const testDatabaseName = Effect.fn("Testing.testDatabaseName")(function* (options: {
  readonly prefix: string;
  readonly migrationsDir: string;
}): Effect.fn.Return<string, InvalidDatabasePrefix, Digest.Digest> {
  if (!DATABASE_PREFIX.test(options.prefix)) {
    return yield* new InvalidDatabasePrefix({ prefix: options.prefix });
  }
  const digest = yield* Digest.Digest;
  const hex = yield* digest.digestHex(
    Digest.sha256,
    new TextEncoder().encode(options.migrationsDir),
  );

  return `${options.prefix}_test_${hex.slice(0, 8)}`;
}, Effect.provide(Digest.layerWebCrypto));

/** One connection attempt against a server's admin database failed. */
export class ServerUnreachable extends Schema.TaggedError<ServerUnreachable>()(
  "ServerUnreachable",
  { cause: Schema.Defect() },
) {}

/**
 * One connection attempt against a server's admin (`postgres`) database.
 * Injected into {@link resolveDatabaseSource} so the resolution order can be
 * exercised without a server; {@link probeServer} is the real one.
 */
export type ServerProbe = (
  adminUrl: Redacted.Redacted<string>,
) => Effect.Effect<void, ServerUnreachable>;

/** A `SELECT 1` over one short-lived connection. */
export const probeServer: ServerProbe = Effect.fn("Testing.probeServer")(
  function* (_adminUrl: Redacted.Redacted<string>) {
    const sql = yield* PgClient.PgClient;
    yield* sql`SELECT 1`;
  },
  (effect, adminUrl) =>
    effect.pipe(
      Effect.provide(
        PgClient.layer({ url: adminUrl, maxConnections: 1, connectTimeout: CONNECT_TIMEOUT }),
      ),
      Effect.mapError((cause) => new ServerUnreachable({ cause })),
    ),
);

/** An explicit but unreachable `PG*` target: this run will not fall back to a container. */
export class DatabaseUnreachable extends Schema.TaggedError<DatabaseUnreachable>()(
  "DatabaseUnreachable",
  { server: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return [
      `no PostgreSQL server at ${this.server}.`,
      "PG* variables are set, so this run will not fall back to Testcontainers —",
      "fix the PG* target, unset it to let the suite start its own server, or set",
      "DATABASE_URL_TEST to an already-migrated database.",
    ].join("\n");
  }
}

/** Where a run's database comes from — the resolved decision, before anything is provisioned. */
export type DatabaseSource =
  /** An explicit, already-migrated database: used as-is, never provisioned or torn down. */
  | { readonly _tag: "Explicit"; readonly url: Redacted.Redacted<string> }
  /** A reachable local server: this checkout's database is dropped, recreated and migrated on it. */
  | {
      readonly _tag: "LocalServer";
      readonly adminUrl: Redacted.Redacted<string>;
      readonly database: string;
      readonly url: Redacted.Redacted<string>;
    }
  /** No explicit config and nothing listening: a fresh container is started via Testcontainers. */
  | { readonly _tag: "Container"; readonly image: string };

/** The inputs {@link resolveDatabaseSource} reads. */
export interface DatabaseSourceOptions {
  /**
   * An environment record to read the settings from instead of the current
   * `ConfigProvider`.
   *
   * @deprecated Provide `ConfigProvider.fromEnvRecord(record)` (or any
   * provider) instead; without either, the default provider reads
   * `process.env`. Removed in the next release.
   */
  readonly env?: ResolutionEnvironment;
  /** The migrations directory, as an absolute path: the per-checkout key of the database name. */
  readonly migrationsDir: string;
  /** The database-name prefix, a lower-case SQL identifier (the application's name, say). */
  readonly dbNamePrefix: string;
  /** The container image the Testcontainers fallback starts (`pgvector/pgvector:pg17`, `postgres:17`, …). */
  readonly image: string;
  /** The server probe: {@link probeServer} when absent. A test substitutes its own. */
  readonly probe?: ServerProbe;
}

/** {@link TestDatabaseConfig} from `options.env` when given, else the current provider. */
const readSettings = (
  options: DatabaseSourceOptions,
): Effect.Effect<TestDatabaseSettings, Config.ConfigError> =>
  options.env === undefined
    ? TestDatabaseConfig
    : TestDatabaseConfig.parse(ConfigProvider.fromEnvRecord(options.env));

const resolveFrom = Effect.fnUntraced(function* (
  settings: TestDatabaseSettings,
  options: DatabaseSourceOptions,
): Effect.fn.Return<DatabaseSource, DatabaseUnreachable | InvalidDatabasePrefix> {
  if (Option.isSome(settings.explicitUrl)) {
    return { _tag: "Explicit", url: settings.explicitUrl.value } as const;
  }
  const { server } = settings;
  const database = yield* testDatabaseName({
    prefix: options.dbNamePrefix,
    migrationsDir: options.migrationsDir,
  });
  const adminUrl = connectionUrl(server, "postgres");
  const probe = options.probe ?? probeServer;
  const reachable = yield* probe(adminUrl).pipe(
    Effect.as(true),
    Effect.catchTag("ServerUnreachable", (unreachable) =>
      server.explicit
        ? Effect.fail(
            new DatabaseUnreachable({ server: serverLabel(server), cause: unreachable.cause }),
          )
        : Effect.succeed(false),
    ),
  );

  if (reachable) {
    return {
      _tag: "LocalServer",
      adminUrl,
      database,
      url: connectionUrl(server, database),
    } as const;
  }
  return { _tag: "Container", image: options.image } as const;
});

/**
 * Resolve where a run's database comes from, in the order the module doc
 * describes: an explicit URL, then a reachable local server (an explicit but
 * unreachable `PG*` target is a {@link DatabaseUnreachable}), then the
 * Testcontainers fallback. The settings are {@link TestDatabaseConfig}, read
 * from the current `ConfigProvider`. Pure apart from the one probe, which
 * only runs when no explicit URL is set.
 */
export const resolveDatabaseSource = Effect.fn("Testing.resolveDatabaseSource")(function* (
  options: DatabaseSourceOptions,
): Effect.fn.Return<
  DatabaseSource,
  DatabaseUnreachable | InvalidDatabasePrefix | Config.ConfigError
> {
  return yield* resolveFrom(yield* readSettings(options), options);
});

/**
 * A platform call that can't fail in a working environment failed anyway.
 * Raised as a defect (`Effect.orDie`), never a typed failure; it names the
 * operation so the squashed cause says what broke.
 */
class PlatformDefect extends Schema.TaggedError<PlatformDefect>()("PlatformDefect", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Starting the Testcontainers fallback failed — most often, no Docker daemon. */
export class ContainerStartFailed extends Schema.TaggedError<ContainerStartFailed>()(
  "ContainerStartFailed",
  { image: Schema.String, server: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return [
      `no PostgreSQL server at ${this.server}, and starting a ${this.image} container via`,
      "Testcontainers failed — is a Docker daemon available (and `@testcontainers/postgresql`",
      "installed)? The suite needs one of:",
      "  - a Docker daemon, or",
      "  - a local PostgreSQL server, with PGHOST/PGPORT/PGUSER/PGPASSWORD pointing at it, or",
      "  - DATABASE_URL_TEST set to an already-migrated database to skip provisioning.",
    ].join("\n");
  }
}

/** A provisioned database: its URL, and the source it was resolved from. */
export interface ProvisionedDatabase {
  readonly url: Redacted.Redacted<string>;
  readonly source: DatabaseSource;
}

/**
 * How a provisioned database is migrated: handed the new database's URL,
 * returns how many migrations ran. The default applies the migrations under
 * {@link ProvisionOptions.migrationsDir} with `./Migrations`'
 * `applyMigrations` over a one-connection `PgClient`.
 */
export type MigrationRunner<E, R> = (url: Redacted.Redacted<string>) => Effect.Effect<number, E, R>;

/** The inputs {@link provisionTestDatabase} takes. */
export interface ProvisionOptions<E = never, R = never> extends DatabaseSourceOptions {
  /**
   * Replaces the default runner (for a harness whose migrations are not a
   * drizzle-kit directory); absent keeps the default.
   */
  readonly applyMigrations?: MigrationRunner<E, R>;
}

/** The default {@link MigrationRunner}: `./Migrations` over a one-connection client. */
const defaultRunner =
  (
    migrationsDir: string,
  ): MigrationRunner<
    MigrationError | PlatformError | SqlError,
    FileSystem.FileSystem | Path.Path
  > =>
  (url) =>
    applyMigrations(migrationsDir).pipe(Effect.provide(PgClient.layer({ url, maxConnections: 1 })));

/** Drop and recreate this checkout's database on the reachable server. */
const recreateDatabase = Effect.fn("Testing.recreateDatabase")(
  function* (
    source: Extract<DatabaseSource, { readonly _tag: "LocalServer" }>,
  ): Effect.fn.Return<void, SqlError, PgClient.PgClient> {
    const admin = yield* PgClient.PgClient;
    // Quoted identifiers; `database` is `<prefix>_test_<hex>` with the prefix
    // restricted to an identifier, so nothing here can close the quote.
    yield* admin.unsafe(`DROP DATABASE IF EXISTS "${source.database}" WITH (FORCE)`);
    yield* admin.unsafe(`CREATE DATABASE "${source.database}"`);
  },
  (effect, source) =>
    Effect.provide(
      effect,
      PgClient.layer({ url: source.adminUrl, maxConnections: 1, connectTimeout: CONNECT_TIMEOUT }),
    ),
);

/**
 * Start a fresh server via Testcontainers, stopped when the scope closes. The
 * import is dynamic so a run that found a reachable server never loads the
 * library or talks to Docker at all.
 */
const startContainer = (
  image: string,
  server: string,
): Effect.Effect<Redacted.Redacted<string>, ContainerStartFailed, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => import("@testcontainers/postgresql"),
      catch: (cause) => new ContainerStartFailed({ image, server, cause }),
    }).pipe(
      Effect.flatMap(({ PostgreSqlContainer }) =>
        Effect.tryPromise({
          try: () => new PostgreSqlContainer(image).start(),
          catch: (cause) => new ContainerStartFailed({ image, server, cause }),
        }),
      ),
    ),
    // An `acquireRelease` finalizer can't fail, so a failed stop is a defect.
    (container) =>
      Effect.tryPromise({
        try: () => container.stop(),
        catch: (cause) =>
          new PlatformDefect({ operation: `stopping the ${image} container`, cause }),
      }).pipe(Effect.orDie),
  ).pipe(Effect.map((container) => Redacted.make(container.getConnectionUri())));

/**
 * Provision a run's fresh, fully-migrated database — resolve the source,
 * then drop / create / migrate on a reachable server, or start and migrate a
 * container — and return its URL. An explicit source is returned as-is.
 *
 * Scoped: a started container stops when the scope closes. From a vitest
 * global setup, hold a `Scope` across the run and close it in the returned
 * teardown:
 *
 * @example
 * ```ts
 * // vitest global setup
 * import * as NodeServices from "@effect/platform-node/NodeServices";
 * import { provisionTestDatabase } from "@thomasfosterau/effect-drizzle-ext-pg/Testing";
 * import * as Effect from "effect/Effect";
 * import * as Exit from "effect/Exit";
 * import * as Redacted from "effect/Redacted";
 * import * as Scope from "effect/Scope";
 *
 * const MIGRATIONS_DIR = "packages/database/migrations";
 *
 * export default async function setup() {
 *   const scope = Effect.runSync(Scope.make());
 *   const database = await Effect.runPromise(
 *     provisionTestDatabase({
 *       migrationsDir: MIGRATIONS_DIR,
 *       dbNamePrefix: "website",
 *       image: "pgvector/pgvector:pg17",
 *     }).pipe(Scope.provide(scope), Effect.provide(NodeServices.layer)),
 *   );
 *   process.env.DATABASE_URL_TEST = Redacted.value(database.url);
 *   return () => Effect.runPromise(Scope.close(scope, Exit.void));
 * }
 * ```
 */
export const provisionTestDatabase = Effect.fn("Testing.provisionTestDatabase")(function* <
  E = MigrationError | PlatformError | SqlError,
  R = FileSystem.FileSystem | Path.Path,
>(
  options: ProvisionOptions<E, R>,
): Effect.fn.Return<
  ProvisionedDatabase,
  | E
  | DatabaseUnreachable
  | InvalidDatabasePrefix
  | Config.ConfigError
  | ContainerStartFailed
  | SqlError
  | MigrationError
  | PlatformError,
  R | FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  const settings = yield* readSettings(options);
  const source = yield* resolveFrom(settings, options);
  if (Predicate.isTagged(source, "Explicit")) return { url: source.url, source };

  const url = Predicate.isTagged(source, "LocalServer")
    ? yield* recreateDatabase(source).pipe(Effect.as(source.url))
    : yield* startContainer(source.image, serverLabel(settings.server));

  const migrate = options.applyMigrations ?? defaultRunner(options.migrationsDir);
  const applied = yield* migrate(url);
  yield* Effect.logInfo(
    `provisioned ${
      Predicate.isTagged(source, "LocalServer")
        ? `'${source.database}'`
        : `a ${source.image} container`
    } (${applied} migrations)`,
  );

  return { url, source };
}, Effect.withLogSpan("provisionTestDatabase"));
