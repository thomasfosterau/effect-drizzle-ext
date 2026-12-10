# `./JsonPath`

_A guide to [`@thomasfosterau/effect-drizzle-ext-pg`](../../packages/pg/README.md). The API reference is the doc comments on each export (your editor's hover, or `vp run docgen`)._

An array Postgres derives from a `jsonb` document with a JSON path, kept in a generated column and indexed, so "which rows contain X?" is an indexed lookup that can't drift from the documents. The typical use is references inside a rich-text document: the document is the only record of what it links to, and the generated column lets you ask which documents link to a target.

The module knows nothing about the document's format. You supply the path that picks out the values that count, and an Effect Schema for one element.

## Defining one

```ts
import { makeJsonPathArray } from "@thomasfosterau/effect-drizzle-ext-pg/JsonPath";
import { jsonb, pgTable, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import * as Schema from "effect/Schema";

const references = makeJsonPathArray({
  path: 'strict $.** ? (@.type == "reference").attrs',
  element: Schema.Struct({ kind: Schema.String, id: Schema.String }),
});

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey(),
    body: jsonb("body").notNull(),
    refs: references.column("refs", (): AnyPgColumn => notes.body),
  },
  (table) => [references.index("notes_refs_idx", table.refs)],
);
```

drizzle-kit emits:

```sql
"refs" jsonb GENERATED ALWAYS AS (coalesce(jsonb_path_query_array("notes"."body", 'strict $.** ? (@.type == "reference").attrs'::jsonpath), '[]'::jsonb)) STORED NOT NULL
CREATE INDEX "notes_refs_idx" ON "notes" USING gin ("refs" jsonb_path_ops);
```

| Member | What it is |
| --- | --- |
| `column(name, source)` | The generated `jsonb` column, typed as an array of the element's encoded type. `source` is a thunk so it can name a sibling column. |
| `index(name, column)` | A GIN index with `jsonb_path_ops`, which supports `@>` and nothing else. |
| `contains(column, value)` | An Effect of `column @> $1::jsonb`, the value encoded through the element Schema as a one-element array. |
| `expression(source)` | The column's expression, for reading the same array where there is no generated column. |

## Notes

- **Use `strict` paths.** In `lax` mode `$.**` can visit an array element twice (once as the element, once unwrapped), so the array can hold duplicates.
- **A partial value matches.** `@>` is containment: `contains(refs, { kind: "note", id })` matches elements with more fields too. Pick an element Schema that describes what you query, or several `contains` calls joined with `or`.
- **The path is part of the DDL.** Changing it changes the generated expression, which drizzle-kit migrates by dropping and re-adding the column (and Postgres recomputes it for every row).
- **A `NULL` source gives `[]`.** The expression coalesces, so the column stays `NOT NULL` over an optional document column.
