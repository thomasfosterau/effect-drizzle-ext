# `./Columns`

_A guide to [`@thomasfosterau/effect-drizzle-ext`](../../packages/core/README.md). The API reference is the doc comments on each export (your editor's hover, or `vp run docgen`)._

- `jsonbSchema(schema, options?)(name)` — a typed `jsonb` custom column backed by an Effect Schema: writes encode through the schema then to JSON text, reads decode driver output straight through the schema. A driver that hands back raw JSON text instead of a parsed value (node-pg, under `@effect/sql-pg`, parses) takes `{ driverReturnsText: true }`; the choice is per driver, never per value, since a parsed jsonb string such as `"123"` looks exactly like the text `123`.
- `tsvector(name)` — a `tsvector` custom column, opaque to the consumer; queries use `sql` template literals to match against it.
- `bytea(name)` — a `bytea` custom column typed `Uint8Array`, never `Buffer` (a runtime that degrades the `Buffer` global, e.g. Cloudflare Workers' `nodejs_compat` types, would silently lose type checking on every `Buffer.*` call).
- `timestamps()` — a fresh `{ createdAt, updatedAt }` pair, `timestamptz NOT NULL DEFAULT now()`. A **factory**, never a shared object: Drizzle column builders are mutable, so a module-level constant reused across tables would hand every table the same two builders.
- `byteaToHex` / `decodeHexBytea` / `hexToBytea` — the hex codec for a `bytea` value, over `effect/encoding`'s `Hex` rather than the Node `Buffer` global; `decodeHexBytea` returns a `Result` failing with an `EncodingError`, and `hexToBytea` **throws `TypeError`** on a malformed input, where `Buffer.from` would silently truncate it.

```ts
export const jsonbSchema: <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, options?: JsonbSchemaOptions) => (name: string) => PgCustomColumnBuilder<…>;
export const tsvector: (name: string) => PgCustomColumnBuilder<…>;
export const bytea: (name: string) => PgCustomColumnBuilder<…>;
export const timestamps: () => { readonly createdAt: …; readonly updatedAt: … };
export const byteaToHex: (bytes: Uint8Array) => string;
export const decodeHexBytea: (hex: string) => Result.Result<Uint8Array, EncodingError.EncodingError>;
export const hexToBytea: (hex: string) => Uint8Array;
```
