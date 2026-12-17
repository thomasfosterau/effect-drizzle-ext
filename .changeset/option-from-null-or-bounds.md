---
"@thomasfosterau/effect-drizzle-ext": patch
---

`numericBounds`, and so `fieldColumnBounds`, `deriveFieldCheckConstraints` and the `./JsonApi` resource bounds, now read the value schema of a `Schema.OptionFromNullOr(...)` attribute as they read `Schema.NullOr(...)`. Switching a bounded `dbColumn` between the two spellings derives the same CHECK, so it needs no migration.
