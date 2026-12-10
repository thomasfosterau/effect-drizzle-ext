---
"@thomasfosterau/effect-drizzle-ext": patch
"@thomasfosterau/effect-drizzle-ext-pg": patch
---

Support drizzle-orm and drizzle-kit 1.0.0-rc.5 as well as rc.6: the peer ranges are `>=1.0.0-rc.5`, and the migration-drift gate reads a version `"9"` (rc.5) chain as well as a `"10"` (rc.6) one, through the installed drizzle-kit. Keep drizzle-kit on the same release as drizzle-orm.
