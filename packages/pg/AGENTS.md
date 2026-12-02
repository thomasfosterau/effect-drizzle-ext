# @thomasfosterau/effect-drizzle-ext-pg

The `@effect/sql-pg` binding of the bridge. `drizzle-kit` (an optional peer) is imported only by `./Tooling`; `@testcontainers/postgresql` (an optional peer) only by `./Testing`'s container fallback, dynamically.

## Boundary

May import from `packages/core` only (`.fallowrc.json` zone `pg`), for the driver-agnostic service factory it specialises.

## Invariants

- **Driver-facing config is `?: T | undefined`, never `Option`** ([docs/CONTRIBUTING.md → Coding guidelines](../../docs/CONTRIBUTING.md#coding-guidelines)): `pgClientFromUrl` / `pgClientFromPool` / `testDatabaseLayer` forward it to `@effect/sql-pg`'s `PgPoolConfig`, which reads `undefined` as "not supplied".
- `pgClientFromPool` never pings at layer build (an application that builds a runtime per request must not open a connection per request); `pgClientFromUrl` always does. Under `@effect/sql-pg` rc.115+ the pool is lazy on its own, so the ping is `pgClientFromUrl`'s explicit `SELECT 1`.
- The test runner pins `maxConnections: 1` so an operation-opened transaction nests as a SAVEPOINT on the same connection and sees the outer transaction's uncommitted writes.
- `./Migrations` applies to a **brand-new** database only (no ledger), one transaction per migration, statements split on `--> statement-breakpoint` because `@effect/sql-pg`'s extended protocol refuses multi-statement queries.
- Provisioning owns drop / create / migrate and the container; fixture users and seed data stay with the application (the harness → database edge is one-way).
- `./Tooling` is bin-less: the application's own task supplies the schema module and runs the Effect.
- **`./Tooling`'s extras generator never names or chains a migration directory itself**: it runs `drizzle-kit generate --custom` and fills the folder drizzle-kit made, so folder order and `prevIds` stay drizzle-kit's. Its output is two phases around drizzle-kit's migration: creates of what tables use (extensions, domains, composite types) before it, what uses tables (functions, triggers) after it, and each phase's `extras.json` records the state after that phase. The extras state is the whole state in the latest-by-name directory's `extras.json`, and a change Postgres can't `ALTER` is an `ExtrasError`, never a silent drop and re-create: the way out is a `recordOnly` migration whose SQL the developer writes. A rename is only ever an explicit hint, never inferred.
- **`./Chain` is append-only and never opens a transaction** (`VERSION-CHAIN-001/002`): every write inserts at `N_max + 1` on the root and every level, never an `UPDATE` or `DELETE` of a version row, and requires `CurrentTransaction`. A plain update never resurrects a tombstone (`VERSION-CHAIN-006`); `restoreVersion` reads every level before writing; `history` is capped (`PERF-DB-001`). The race is closed by the root `(id, version)` key, not by a lock: keep the precondition check and the append on the same head read. **`refine` is the one write that changes a stable row**: it sets the identity row's `type` (guarded on the old one, so a lost race is a `VersionConflict`), lets the refinable arcs cascade it, and only inserts the added levels' stable rows; every other write leaves stable rows alone. Error names and fields stay pulpit's, so `pulpit-drizzle-pg` maps them one to one.
- **`./Outbox` never opens a transaction and drains under one lock per table**: `append` writes in the caller's `CurrentTransaction`; `drain` takes `pg_try_advisory_xact_lock` on the table name before it claims, publishes before it marks published, and returns `0` when another drain holds the lock. Don't swap the lock for `SKIP LOCKED`: concurrent drains would publish one stream's events out of order.
- **`./Documents` never rewrites a row**: `put` is `INSERT … ON CONFLICT DO NOTHING`, and the key is the database's `digest(document::text, 'sha256')`, never a hash computed in JavaScript, whose JSON text would differ from `jsonb`'s canonical form.
- **`./VersionedRow` writes in one guarded statement**: `update` / `delete` are `… WHERE id = $1 AND version = $2 RETURNING version`, so a racing writer waits on the row lock and then finds the version moved (`StaleVersion`); only a miss reads the row again, to tell `NodeNotFound` from `StaleVersion`. `insert` is never an upsert.
- **`./ExternalIds` never moves a link**: `link` inserts or reports `present` / `taken`; re-pointing an id is a delete and a link the application writes on purpose.

## Terms

- **Database services** — the `{ Database, CurrentTransaction, transact, readHandle, make, layer, queries, locate }` record `makePgDatabase` returns, typed over one application's `relations` graph. An application calls it once.
- **Always-open** — `transact` never joins an ambient transaction; nested calls are SAVEPOINTs. The invariant lives in [core's AGENTS.md](../core/AGENTS.md#invariants).
- **Sentinel rollback** — the `./Testing` runner wraps a spec in an outer transaction it always fails with a sentinel so nothing the spec wrote survives.
- **Fixture chain** — `tests/fixtures/`: a schema module and the drizzle-kit migrations generated from it (regenerate with `vp exec drizzle-kit generate --config tests/fixtures/drizzle.config.ts --name <slug>` from `packages/pg`; never hand-edit `migrations/`, and `.prettierignore` keeps the formatter off it). The integration suite provisions from it; the `./Tooling` guards run against it in the unit suite.
- **Provisioning** — `provisionTestDatabase`: explicit URL → reachable local server (drop / create / migrate) → Testcontainers; an explicit but unreachable `PG*` target is an error, never a fallback. Preferenceflow's `local-database.ts` is the reference.
- **Leaf chain** — one leaf's `./Chain` operations (`create` / `update` / `restore` / `delete` / `refine` / `restoreVersion` / `setPointer` / `head` / `load` / `getVersion` / `history`); its state is keyed by field across the leaf's path, and its tri-state patch is core's `./Update` rule.
- **Extras** — the Postgres objects drizzle-kit's diff doesn't cover (extensions, domains, composite types, functions, triggers), declared in TypeScript and migrated by `./Tooling`'s `generateMigrations` (or one phase at a time by `generateExtrasMigration`).
- **TIN** — PlanetScale's full-text search extension (`CREATE EXTENSION tin`). `./Tin` only builds Drizzle `SQL` fragments for it (the `==>` operator, the `tin.*` functions, the `tin` index method): the query is always a bound parameter, and no TIN behaviour is emulated or checked locally, because the integration image doesn't ship it.
- **Connect seam** — a `SqlError` raised while opening or acquiring a connection (`operation` of `connect` / `acquireConnection`), the only failure class the test runner retries.
