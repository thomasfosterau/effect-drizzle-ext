/**
 * Runs after packages/pg's global setup, which provisions the run's database
 * and sets `DATABASE_URL_TEST`: applies this package's fixture migrations (its
 * own `domain` schema) to it, unless an explicit database already has them.
 */

import * as NodeServices from "@effect/platform-node/NodeServices";
import { PgClient } from "@effect/sql-pg";
import { applyMigrations } from "@thomasfosterau/effect-drizzle-ext-pg/Migrations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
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

export default async function setup(): Promise<void> {
  // Read here, not through Config: the provider snapshots the environment
  // before packages/pg's setup sets it.
  const url = Redacted.make(process.env.DATABASE_URL_TEST ?? "");
  const layer = PgClient.layer({ url, maxConnections: 1 }).pipe(
    Layer.provideMerge(NodeServices.layer),
  );
  const runtime = ManagedRuntime.make(layer);
  // A failure fails the whole run, so the pool only needs closing on success.
  await runtime.runPromise(migrate());
  await runtime.dispose();
}
