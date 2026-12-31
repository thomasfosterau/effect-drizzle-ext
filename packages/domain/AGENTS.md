# @thomasfosterau/effect-drizzle-ext-domain

effect-domain's ports (`Transaction`, `Repository`, `Outbox`) on PostgreSQL over this repository's `core` and `pg`.

## Boundary

May import from `packages/core` and `packages/pg` (`.fallowrc.json` zone `domain`), and from `@thomasfosterau/effect-domain`, a peer. Nothing in `core` or `pg` imports it.

## Invariants

- **Every port runs on the open `CurrentTransaction` and never opens one** except `Transaction.layer`, whose `atomically` is the always-open `transact` (`TX-001` is the kernel's). Called outside one, a repository or the outbox dies.
- **Failures map one way**: a chain conflict (taken id, moved head, lost race) is `VersionConflict`; a named unique, foreign key, check or exclusion constraint is `ConstraintViolated` with its name; a retryable driver failure is `TransientFailure`; on `load`, stored state (fields, open statements, locales) that the aggregate's `stored` schema doesn't decode is `StoredStateInvalid`, since versions and documents outlive schema changes; anything else a defect. `internal/failures.ts` is the one place this happens.
- **`InstanceRepository` writes every column of the type's path** in its schema's encoded form (`null` for an absent optional field), so nothing carries forward unseen, and a refinement is one `refine` chain write that keeps the node's id and history. An instance's locales are its leaf's keyed `locale` level, written whole: the base locale's row (its text in the declared columns) and one row per facet.
- **Open statements are one document per version**, stored through pg's `./Documents` (content-addressed, so an unchanged set is not stored again); the root's level keeps its hash.
- **The derived tree is DDL**: changing `OntologyTree.spec` (level names, the statements column, the locale level's columns) changes the tables every consumer migrates.
- **`Reads` agrees with `Read.evaluate`** (`READ-001`, effect-domain's): every read reads its type's leaf view, never a base table but the identity and keyed tables, and `tests/integration/reads.test.ts` runs effect-domain's `Testing.verifyReads` with computed fields in SQL and in memory. A new kernel read feature adds its SQL here when that suite gains a case.

- **`DomainStore.makeTables` mirrors `SqlDomainStore.createTables`** in effect-domain: the same names, columns and keys. The store's queries stay the kernel's, on the database's own `PgClient`; nothing here reimplements them.

## Tests

`tests/ports.test.ts` runs the ports over in-memory fakes; `tests/integration/` runs them on PostgreSQL in the shared integration database, under this package's own `domain` and `reads` schemas (`tests/fixtures/`, regenerated with `vp exec drizzle-kit generate --config tests/fixtures/drizzle.config.ts --name <slug>` from this package).
