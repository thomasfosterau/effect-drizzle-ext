---
"@thomasfosterau/effect-drizzle-ext": minor
---

`Compile.compile` emits an order and keyset a plain index can serve, keeping the same rows in the same order. A key that can't be `NULL` (a base table's own `NOT NULL` column, or a path named in the new `notNull` option, such as a view's `id`) sorts without a `NULLS` clause, and a cursor page ANDs a bound on the first key (`key >= v` ascending, `key <= v` descending when the key can't be `NULL`) ahead of the keyset disjunction. The query SQL changes; no DDL does. The compile guide lists the index each order needs.
