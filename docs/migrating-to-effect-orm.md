# Moving to effect-orm

effect-drizzle-ext is in maintenance: it gets fixes, not new features. New work on typed SQL, the versioned ontology and Postgres helpers happens in [effect-orm](https://github.com/thomasfosterau/effect-orm), which builds its own queries and migrations instead of wrapping Drizzle. Applications that stay on Drizzle can keep using this library; this page is for those that move.

## What replaces what

| effect-drizzle-ext | effect-orm |
| --- | --- |
| `Annotation` + `Derive` (tables from Schema annotations) | `Table.fromSchema` / `Table.fromModel`, with overrides per field and the `sqlColumn` / `sqlTable` annotations |
| `VersionedChain` (`defineTree`, `makeTreeTables`, `makeTreeViews`) and pg `Chain` | effect-orm-pg `VersionTree.define` / `tables` / `views` and `VersionChain.make`, including fact-scoped levels and the `refinable` hook |
| `Errors` (constraint classification) | `DatabaseError`: `UniqueViolation`, `ForeignKeyViolation`, … and `mapConstraint` |
| `Database`, pg `PgDatabase` (`transact`, `readHandle`) | `Client.Service` / `Client.make`, `db.transaction(effect, options)`, read replicas |
| `Columns` (`jsonbSchema`, `bytea`, `tsvector`, …) | `Column.jsonb(schema)`, `Column.bytea()`, `Column.tsvector()` and the other dialect columns |
| `Search`, `PostGis`, pg `Tin`, pg `JsonPath` | effect-orm-pg `Search`, `Postgis`, `Tin` / `Tinql`, `Json` |
| pg `Tooling` (functions, triggers, domains, composite types beside drizzle-kit; drift and view-dependency guards) | declared `Function`, `Trigger`, `Type.domain`, `Composite` objects in the migrator, which recreates dependent views itself; `Catalog.verify` and `effect-orm check` for drift |
| pg `Migrations` (`applyMigrations`) | `Migrator.apply`, or migration folders (`effect-orm generate`, `MigrationFiles.applyFolder`) |
| pg `Testing` | effect-orm-pg `Testing.rolledBack` / `Testing.attempt` |
| `Query` (paging, unpaged totals), `Sort`, `Update`, `JsonApi` / `JsonApiDerive`, `Compile` | No direct counterpart. Port the parts you use into your application over effect-orm's builders (windows, `orderBy`, `set`), as the website did. |

## Taking over a drizzle-kit database

effect-orm adopts a database drizzle-kit has been migrating: declare the same schema with effect-orm and point `EffectOrm.Schema` (or `effect-orm baseline`) at the drizzle-kit folder with `baseline: true`. It replays drizzle-kit's snapshots, checks your declaration against them, and writes a baseline migration that records the state without running anything. The [README](https://github.com/thomasfosterau/effect-orm#taking-over-from-drizzle-kit) has the details.

Differences to expect in the first migration after the baseline:

- **Constraint names.** effect-orm names unnamed constraints as Postgres does (`<table>_<columns>_fkey`, `_key`, `_pkey`). Drizzle's names differ, so the first migration renames them, unless you name each constraint explicitly to keep drizzle's.
- **Views.** effect-orm's views are typed from a `SELECT`; a view that drizzle-kit held as raw SQL is recreated from its query, and so is every view over a table whose columns change.
- **Objects from custom migrations** (`drizzle-kit generate --custom`) are listed as unchecked rather than compared. Declare them in effect-orm so its migrator owns them from then on.
- **Version-tree fact tables** are typed `${level}_${string}`, so two of them in one query need `Table.alias`.

Move one database at a time: the baseline is per database, and a database is migrated either by drizzle-kit or by effect-orm, never both.
