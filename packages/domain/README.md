# `@thomasfosterau/effect-drizzle-ext-domain`

effect-domain's ports on PostgreSQL over effect-drizzle-ext: the kernel's `Transaction` over `transact`, aggregate repositories on version chains, an ontology's types as a level tree with refinement as a chain move, the kernel's reads compiled to SQL over the tree's views, and the `Outbox` over the pg outbox table.

**Disclaimer:** This repository and package have been created using Claude Code. The package's API and functionality is in flux, so expect churn and breaking changes.

## Install

```bash
pnpm add @thomasfosterau/effect-drizzle-ext-domain @thomasfosterau/effect-domain @thomasfosterau/effect-drizzle-ext-pg effect drizzle-orm @effect/sql-pg
```

`@thomasfosterau/effect-domain`, `effect`, `drizzle-orm` and `@effect/sql-pg` are peers.

## Example

```ts
import {
  InstanceRepository,
  OntologyTree,
  Outbox,
  Transaction,
} from "@thomasfosterau/effect-drizzle-ext-domain";
import { makeVersionChain } from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import * as Layer from "effect/Layer";
import { database, documents, outbox, statements, Works, workTables } from "./schema.ts";

// `workTables` is `makeTreeTables(OntologyTree.make(Works), …)`, migrated with drizzle-kit.
const chain = makeVersionChain({
  tree: OntologyTree.make(Works),
  tables: workTables,
  CurrentTransaction: database.CurrentTransaction,
});

export const DomainLive = Layer.mergeAll(
  Transaction.layer(database),
  InstanceRepository.layer(Works, {
    chain,
    statements,
    CurrentTransaction: database.CurrentTransaction,
  }),
  Outbox.layer({ outbox, CurrentTransaction: database.CurrentTransaction }),
);
```

A read (`Read.make` in effect-domain) runs over the tree's leaf views (`makeTreeViews(tree, tables, { schema })`, migrated too), with every aggregate its relationships reach:

```ts
import { Reads } from "@thomasfosterau/effect-drizzle-ext-domain";
import { sql } from "drizzle-orm";
import { database, LongWorks, workTables, workTree, workViews } from "./schema.ts";

export const LongWorksLive = Reads.layer(LongWorks, {
  storage: [{ tree: workTree, tables: workTables, views: workViews }],
  readHandle: database.readHandle,
  // Optional: computed fields in SQL; the rest filter and sort in memory.
  computed: { shouted: (row) => sql`upper(${row.title})`.mapWith(Reads.decoders.text) },
});
```

Fields are stored in their schema's encoded form (`Schema.OptionFromNullOr` for a nullable column, a struct as `jsonb`, a many relationship as `text[]` or `jsonb`). A type with translatable fields (`FieldRole.translatable`) gets a keyed `locale` level, so its builder registry needs `integer` and `boolean` kinds besides the fields' own.

An [Alchemy Domain](https://www.npmjs.com/package/@alchemy.run/domain) model hosted by effect-domain's `DomainPlatform` (0.3 or later) runs on the same ports, and also keeps its events, command receipts and view snapshots. Export their tables from your schema module and provide effect-domain's own store on the `PgClient` the database is built on, so that it writes in the transactions `Transaction.layer` opens:

```ts
// schema.ts, migrated with drizzle-kit
export const domain = pgSchema("domain");
export const { streams, entries, receipts, consumers } = DomainStore.makeTables({ schema: domain });

// The schema's name goes in the store's prefix.
const PlatformLive = DomainPlatform.layer([Works]).pipe(
  Layer.provideMerge(
    Layer.merge(DomainLive, SqlDomainStore.layer({ prefix: "domain.effect_domain_" })),
  ),
);
```

## Entries

| Subpath | Contents |
| --- | --- |
| `.` | Every module below as a namespace. |
| `./Transaction` | The kernel's `Transaction` over the database's `transact`, with the driver-failure mapping. |
| `./ChainRepository` | A repository on one leaf of a version chain, mapped by the application's `fromRow` / `toRow`; `load` decodes with the aggregate's `stored` schema. |
| `./DomainStore` | `makeTables`: the four tables of effect-domain's `SqlDomainStore`, for drizzle-kit to migrate. |
| `./OntologyTree` | The level tree of an aggregate declared on an ontology's root type: a level per type, the open statements column on the root's, a keyed `locale` level for translatable fields. |
| `./InstanceRepository` | That aggregate's repository over the tree's chains: refinement is a chain move, open statements a document, locales the keyed `locale` level. |
| `./Reads` | A read's implementation: compiled with core's `./Compile` over the leaf views, relationships as `EXISTS`, translatable fields in the preferred locale. |
| `./Outbox` | The kernel's `Outbox` over the pg outbox table, in the saving transaction. |
