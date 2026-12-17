---
"@thomasfosterau/effect-drizzle-ext": minor
---

Derived `CHECK` constraints are now the intersection of every bound a schema declares. `numericBounds` keeps the stricter bound on each side (an exclusive bound wins a tie), so it returns at most one key per side, and `deriveCheckConstraintsFrom` narrows hand-written bounds the same way before it renders `BETWEEN`.

The emitted DDL changes only for a column whose schema stacks several checks on one side (`isGreaterThanOrEqualTo(5)` with `isGreaterThanOrEqualTo(0)`, or `isGreaterThan(0)` with `isGreaterThanOrEqualTo(-5)`): its constraint now matches the schema (`col >= 5`; `col > 0 AND col <= 10` instead of `col BETWEEN -5 AND 10`). Its name's suffix can change with it (`_non_negative` becomes `_min` when a minimum stricter than `0` wins), unless it pins `checkName`. Every other constraint is byte-identical. Run `db:generate` after upgrading: an empty migration means no column was affected.
