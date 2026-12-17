---
"@thomasfosterau/effect-drizzle-ext": minor
---

`jsonbSchema` no longer parses a string the driver hands back a second time, so a stored jsonb string such as `"123"`, `"null"` or `"[1,2]"` reads back as that string instead of failing or decoding as a number, null or array. Reads now decode the driver's value straight through the schema.

Breaking for a driver that returns `jsonb` as raw JSON text (node-pg, under `@effect/sql-pg`, parses it and needs no change): pass `jsonbSchema(schema, { driverReturnsText: true })`.
