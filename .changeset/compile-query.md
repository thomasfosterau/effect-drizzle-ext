---
"@thomasfosterau/effect-drizzle-ext": minor
"@thomasfosterau/effect-drizzle-ext-pg": minor
---

Add `./Compile`: an effect-ext `Query` compiled to a Drizzle `WHERE`, `ORDER BY`, `LIMIT` and `OFFSET` over a table's or view's columns, with `Exists` as a correlated subquery over a relationship, nested struct paths in a joined table as correlated scalar subqueries, a `tiebreak` for a total order and keyset pages (`after`, `cursor`). It selects the rows `Query.run` returns, in the same order.

**Breaking:** the `effect` peer is now `^4.2.0`, since effect-ext 0.5, which `./Compile` needs for `Query`'s `Exists`, peers on it. effect-ext moves to `^0.5.0 || ^0.6.0`.
