---
"@thomasfosterau/effect-drizzle-ext-domain": minor
---

Add `DomainStore.makeTables`: the four tables that effect-domain's `SqlDomainStore` keeps an Alchemy Domain model's events, command receipts and view snapshots in, as Drizzle tables for drizzle-kit to migrate. effect-domain's store then runs on the database's own `PgClient`, in the transaction `Transaction.layer` opens.
