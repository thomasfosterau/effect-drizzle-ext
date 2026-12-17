/**
 * Runs after packages/pg's global setup, which provisions the run's database
 * and sets `DATABASE_URL_TEST`: applies this package's fixture migrations (its
 * own `domain` schema) to it, unless an explicit database already has them.
 */

import * as NodeServices from "@effect/platform-node/NodeServices";
import { PgClient } from "@effect/sql-pg";
import { applyMigrations } from "@thomasfosterau/effect-drizzle-ext-pg/Migrations";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { SqlClient } from "effect/sql/SqlClient";

const MIGRATIONS_DIR = `${import.meta.dirname}/../fixtures/migrations`;

const migrate = Effect.fn("domain/globalSetup.migrate")(function* () {
  const sql = yield* SqlClient;
  const [present] = yield* sql<{ readonly exists: boolean }>`
    SELECT to_regnamespace('domain') IS NOT NULL AS exists`;
  if (present?.exists) return 0;
  // The document table's hash is `digest(…)`.
  yield* sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`;
  return yield* applyMigrations(MIGRATIONS_DIR);
});

const setup = Effect.gen(function* () {
  const url = yield* Config.Redacted("DATABASE_URL_TEST");
  return yield* migrate().pipe(Effect.provide(PgClient.layer({ url, maxConnections: 1 })));
}).pipe(
  Effect.provide(NodeServices.layer),
  // A provider of its own, which reads the environment on first use: by then
  // packages/pg's setup has set `DATABASE_URL_TEST`.
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
);

export default (): Promise<void> => Effect.runPromise(Effect.asVoid(setup));
