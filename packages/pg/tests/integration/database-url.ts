/**
 * The integration specs' one read of the database URL the global setup
 * provisioned (`DATABASE_URL_TEST`, else an explicit `DATABASE_URL`), through
 * Effect `Config` rather than `process.env`, and the `@effect/vitest` block
 * every spec's `it.effect` runs in.
 *
 * @module packages/pg/tests/integration/database-url
 */

import * as PgClient from "@effect/sql-pg/PgClient";
import { layer } from "@effect/vitest";
import type { AnyRelations } from "drizzle-orm/relations";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { PgDatabase } from "../../src/PgDatabase.ts";
import { testDatabaseLayer } from "../../src/Testing.ts";

/**
 * The provisioned database's URL. The global setup always sets
 * `DATABASE_URL_TEST`, so a missing one is a broken harness: a defect, not a
 * failure a spec handles.
 */
export const testDatabaseUrl: Effect.Effect<Redacted.Redacted<string>> = Effect.orDie(
  Config.Redacted("DATABASE_URL_TEST").pipe(Config.orElse(() => Config.Redacted("DATABASE_URL"))),
);

/** {@link testDatabaseLayer} over the provisioned database's URL. */
export const integrationDatabaseLayer = <Relations extends AnyRelations, Key extends string>(
  database: Pick<PgDatabase<Relations, Key>, "layer">,
): Layer.Layer<Key, SqlError> =>
  Layer.unwrap(Effect.map(testDatabaseUrl, (url) => testDatabaseLayer(database, { url })));

/**
 * An `@effect/vitest` `layer` block over {@link integrationDatabaseLayer}: one
 * pool for the block's specs, built before the first and closed after the
 * last, with `setup` (committed DDL a block needs before its first spec, or
 * services its specs read) built once against it. A live database runs on the
 * live clock, so the test services are left out.
 */
export const integrationLayerWith = <Relations extends AnyRelations, Key extends string, ROut, E>(
  database: Pick<PgDatabase<Relations, Key>, "layer">,
  setup: Layer.Layer<ROut, E, Key>,
) =>
  layer(Layer.provideMerge(setup, integrationDatabaseLayer(database)), {
    excludeTestServices: true,
  });

/** {@link integrationLayerWith} with nothing to set up. */
export const integrationLayer = <Relations extends AnyRelations, Key extends string>(
  database: Pick<PgDatabase<Relations, Key>, "layer">,
) => integrationLayerWith(database, Layer.empty);

/**
 * A second pool on the provisioned database, open for the spec's scope: a
 * connection of its own, for specs that race two committing transactions.
 * Built in a fresh memo map, since a block's would hand back its own pool.
 */
export const separateDatabase = <Relations extends AnyRelations, Key extends string>(
  database: Pick<PgDatabase<Relations, Key>, "layer">,
) =>
  Effect.gen(function* () {
    const memoMap = yield* Layer.makeMemoMap;
    return yield* Layer.buildWithMemoMap(
      integrationDatabaseLayer(database),
      memoMap,
      yield* Effect.scope,
    );
  });

/** No other backend waited on a lock within {@link awaitLockWaiter}'s deadline. */
class NoLockWaiter extends Schema.TaggedError<NoLockWaiter>()("NoLockWaiter", {
  message: Schema.String,
}) {}

/**
 * Resolves once another backend on the provisioned database waits on a lock,
 * polling from a connection of its own. A race spec awaits it before letting
 * the first writer commit, so the second writer is known to be blocked rather
 * than given a fixed time to get there.
 */
export const awaitLockWaiter: Effect.Effect<void, NoLockWaiter | SqlError> = Effect.gen(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const waiting = sql<{ readonly n: number }>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`.pipe(
      Effect.flatMap((rows) =>
        (rows[0]?.n ?? 0) > 0
          ? Effect.void
          : Effect.fail(new NoLockWaiter({ message: "no backend is waiting on a lock" })),
      ),
    );
    yield* Effect.retry(waiting, {
      while: Schema.is(NoLockWaiter),
      schedule: Schedule.spaced("5 millis"),
      times: 2_000,
    });
  },
).pipe(
  Effect.provide(
    Layer.unwrap(Effect.map(testDatabaseUrl, (url) => PgClient.layer({ url, maxConnections: 1 }))),
  ),
);
