# `./Compile`

_A guide to [`@thomasfosterau/effect-drizzle-ext`](../../packages/core/README.md). The API reference is the doc comments on each export (your editor's hover, or `vp run docgen`)._

An effect-ext [`Query`](https://github.com/thomasfosterau/effect-ext/blob/trunk/packages/effect-ext/src/Query.ts) (a filter, a sort and a window, typed against a record) compiled to Drizzle SQL, so a SQL backend runs the same query `Query.run` runs in memory and keeps the same rows in the same order. It knows nothing of the record's schema or of any domain: the caller says which column each field path reads and how each relationship joins.

## Targets

A `Target` maps each field path to what it reads, and each relationship name to how its rows join:

```ts skip-type-checking
const workTarget: Compile.Target = {
  fields: {
    ...getColumns(work),
    "address.city": work.city, // a nested struct flattened into columns
    meta: Compile.nested(workMeta, sql`${workMeta.workId} = ${work.id}`, {
      fields: { note: workMeta.note }, // a nested struct in another table, one row per record
    }),
  },
  relationships: () => ({
    author: { from: person, on: sql`${person.id} = ${work.authorId}`, target: personTarget },
  }),
};
```

A table's columns and a tree's level views (`makeTreeViews`) both work as `fields`. `relationships` is a thunk, so two targets can name each other; alias a relationship's table (`alias(work, "cited")`) when it is the outer table too.

## Compiling

`compile(query, target, options)` returns a `Result` of `{ where, orderBy, limit, offset }`, ready for a select:

```ts skip-type-checking
const c = Result.getOrThrow(Compile.compile(query, workTarget, { tiebreak: ["id"] }));
const page = db
  .select()
  .from(work)
  .where(Option.getOrUndefined(c.where))
  .orderBy(...c.orderBy)
  .offset(c.offset)
  .$dynamic();
const rows = yield * Option.match(c.limit, { onNone: () => page, onSome: (n) => page.limit(n) });
```

It fails with `CompileError` on a field or relationship the target lacks, a path that names a whole nested struct, a value that isn't a string, number, bigint, boolean or `DateTime`, or a filter it has no SQL for (`Query`'s `relates` and `asAt`).

## Semantics

These match `Query.run`, and `packages/pg/tests/integration/compile.test.ts` checks the two keep the same rows in the same order against PostgreSQL:

- **An `Option` field is a nullable column, two-valued.** `None` fails every test (`ne` included) and passes its negation, so `not` is compiled by pushing it to the leaves: a negated leaf is `(<leaf>) IS NOT TRUE`, `not(isSome(x))` is `x IS NULL`.
- **Strings compare and sort by code point** (`COLLATE "C"`), as `Order.String` does; a `uuid` column compares as text, so a malformed id matches nothing. `contains`, `startsWith` and `endsWith` are `strpos`, `starts_with` and `right`, never `LIKE`, so no character is a wildcard.
- **`None` sorts first ascending**, so last descending (`NULLS FIRST` / `NULLS LAST`). A key that can't be `NULL` takes no `NULLS` clause: a base table's own `NOT NULL` column, or a path named in `notNull`. A view's or a table alias's columns never count on their own, since a left join can null a column its table declares `NOT NULL`; name the ones you know are never `NULL` (a view's `id`, say) in `notNull`. The same holds for a base table's columns when the `FROM` left-joins that table: don't build such a target from them.
- **`Exists`** is `EXISTS (SELECT 1 FROM <from> WHERE <on> AND <filter>)`, and its negation `NOT EXISTS`.
- **A path through a nested struct in another table** is a correlated scalar subquery, `NULL` without a row; the `on` must correlate at most one.
- **`DateTime`** binds as a `Date`; pass `encode` for a column that stores time otherwise.

## Paging

`Query.run` keeps ties in input order, which SQL doesn't have: pass `tiebreak` (a primary key) to make the order total. `after` starts a page past a cursor (keyset pagination), before the query's own `offset`; `cursor(query, record, tiebreak)` reads one off the last record of the previous page.

A cursor page ANDs a bound on the first key ahead of the keyset disjunction (`key >= v` ascending; `key <= v` descending when the key can't be `NULL`), so an index on that key can start its scan at the cursor rather than filter from the start.

## Indexes

The order is what an index has to match, not the reverse: strings sort by code point on purpose. An index serves an order when it lists the same expressions with the same directions and `NULLS` placement as `orderBy` (or all of them reversed). A string column (a `uuid` included) is the expression `((col)::text COLLATE "C")`, which `Where.codePointKey(column)` builds; the `tiebreak` is always ascending. For `orderBy(key)` with `tiebreak: ["id"]` and an integer `id`:

| Key | Ascending | Descending |
| --- | --- | --- |
| `NOT NULL` integer | `(key, id)` | `(key DESC, id)` |
| nullable integer | `(key NULLS FIRST, id)` | `(key DESC NULLS LAST, id)` |
| `NOT NULL` text | `(((key)::text COLLATE "C"), id)` | `(((key)::text COLLATE "C") DESC, id)` |
| nullable text | `(((key)::text COLLATE "C") NULLS FIRST, id)` | `(((key)::text COLLATE "C") DESC NULLS LAST, id)` |

A nullable `id` (a view's, unless named in `notNull`) adds `NULLS FIRST` to its column.
