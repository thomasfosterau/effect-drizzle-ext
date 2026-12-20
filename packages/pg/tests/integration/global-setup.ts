/**
 * Vitest global setup for the integration suite: provision this run's
 * database through the package's own export, `provisionTestDatabase` from
 * `./Testing`, reading its settings through the default `ConfigProvider`
 * (the environment, after `.env` is loaded into it) — an explicit
 * `DATABASE_URL_TEST` / `DATABASE_URL` wins and is used as-is; otherwise a fresh
 * database on a reachable local server, or a `pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`
 * container via Testcontainers, migrated with the committed fixture chain
 * (`tests/fixtures/migrations`) by `./Migrations`' `applyMigrations`.
 *
 * This runs ONCE in vitest's main process, before any project's worker forks
 * spawn, so the `DATABASE_URL_TEST` set here is inherited by every fork. The
 * provisioning scope is held open across the run and closed by the returned
 * teardown, which stops a container if one was started.
 */

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import { provisionTestDatabase } from "../../src/Testing.ts";

/** The committed fixture chain; an absolute path, so the database name is per-checkout. */
const MIGRATIONS_DIR = `${import.meta.dirname}/../fixtures/migrations`;

/** Matches CI's service container (ci.yml) and the website / gardeneria applications'. */
const CONTAINER_IMAGE =
  "pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  if (yield* fs.exists(".env")) process.loadEnvFile(".env");
  const scope = yield* Scope.make();
  const database = yield* provisionTestDatabase({
    migrationsDir: MIGRATIONS_DIR,
    dbNamePrefix: "effect_drizzle_ext",
    image: CONTAINER_IMAGE,
  }).pipe(Scope.provide(scope));
  // The worker forks read the URL from their inherited environment; only a
  // write to the process environment reaches them.
  // @effect-diagnostics-next-line processEnvInEffect:off
  process.env.DATABASE_URL_TEST = Redacted.value(database.url);
  return scope;
}).pipe(Effect.provide(NodeServices.layer));

export default (): Promise<() => Promise<void>> =>
  Effect.runPromise(setup).then(
    (scope) => (): Promise<void> => Effect.runPromise(Scope.close(scope, Exit.void)),
  );
