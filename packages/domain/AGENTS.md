# @thomasfosterau/effect-drizzle-ext-domain

effect-domain's ports (`Transaction`, `Repository`, `Outbox`) on PostgreSQL over this repository's `core` and `pg`. Private until published.

## Boundary

May import from `packages/core` and `packages/pg` (`.fallowrc.json` zone `domain`), and from `@thomasfosterau/effect-domain`, a peer. Nothing in `core` or `pg` imports it.

## Invariants

- **Every port runs on the open `CurrentTransaction` and never opens one** except `Transaction.layer`, whose `atomically` is the always-open `transact` (`TX-001` is the kernel's). Called outside one, a repository or the outbox dies.
- **Failures map one way**: a chain conflict (taken id, moved head, lost race) is `VersionConflict`; a named unique, foreign key, check or exclusion constraint is `ConstraintViolated` with its name; a retryable driver failure is `TransientFailure`; anything else a defect. `internal/failures.ts` is the one place this happens.
- **`InstanceRepository` writes every column of the type's path** (`null` for an absent optional field), so nothing carries forward unseen, and a refinement is one `refine` chain write that keeps the node's id and history.
- **Open statements are one document per version**, stored through pg's `./Documents` (content-addressed, so an unchanged set is not stored again); the root's level keeps its hash.
- **The derived tree is DDL**: changing `OntologyTree.spec` (level names, the statements column) changes the tables every consumer migrates.

## Tests

`tests/ports.test.ts` runs the ports over in-memory fakes; `tests/integration/` runs them on PostgreSQL in the shared integration database, under this package's own `domain` schema (`tests/fixtures/`, regenerated with `vp exec drizzle-kit generate --config tests/fixtures/drizzle.config.ts --name <slug>` from this package).
