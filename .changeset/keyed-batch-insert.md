---
"@thomasfosterau/effect-drizzle-ext-pg": patch
---

`./Chain` writes a version's keyed-level rows in one multi-row `INSERT` instead of one statement per key.
