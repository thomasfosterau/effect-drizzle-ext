# `@thomasfosterau/effect-drizzle-ext-domain`

effect-domain's ports on PostgreSQL over effect-drizzle-ext: the kernel's `Transaction` over `transact`, aggregate repositories on version chains, an ontology's types as a level tree with refinement as a chain move, and the `Outbox` over the pg outbox table. Not yet published.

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

## Entries

| Subpath | Contents |
| --- | --- |
| `.` | Every module below as a namespace. |
| `./Transaction` | The kernel's `Transaction` over the database's `transact`, with the driver-failure mapping. |
| `./ChainRepository` | A repository on one leaf of a version chain, mapped by the application's `fromRow` / `toRow`. |
| `./OntologyTree` | The level tree of an aggregate declared on an ontology's root type: a level per type, the open statements column on the root's. |
| `./InstanceRepository` | That aggregate's repository over the tree's chains: refinement is a chain move, open statements a document. |
| `./Outbox` | The kernel's `Outbox` over the pg outbox table, in the saving transaction. |
