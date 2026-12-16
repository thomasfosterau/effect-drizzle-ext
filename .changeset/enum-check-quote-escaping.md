---
"@thomasfosterau/effect-drizzle-ext": patch
---

`enumCheck` now doubles single quotes in its vocabulary values, so a value containing `'` renders as one SQL string literal instead of breaking (or injecting into) the generated CHECK. Values without a quote render byte-identically, so existing migrations see no drift.
