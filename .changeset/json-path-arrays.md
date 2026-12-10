---
"@thomasfosterau/effect-drizzle-ext-pg": minor
---

Add `./JsonPath`: `makeJsonPathArray({ path, element })` defines a `jsonb` column Postgres generates from another `jsonb` column with `jsonb_path_query_array`, its GIN (`jsonb_path_ops`) index, and a `contains` predicate that encodes its value through the element Schema and compiles to `column @> $1::jsonb`.
