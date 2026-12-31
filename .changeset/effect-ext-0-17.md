---
"@thomasfosterau/effect-drizzle-ext": minor
"@thomasfosterau/effect-drizzle-ext-domain": minor
---

Accept `@thomasfosterau/effect-ext` 0.14 to 0.17. `Compile` fails with a `CompileError` whose new reason is `UnsupportedFilter` for a filter it has no SQL for, such as effect-ext 0.15's `relates` and `asAt`, instead of throwing.
