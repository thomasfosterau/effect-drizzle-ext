import * as Query from "@thomasfosterau/effect-ext/Query";
import { getColumns, sql, type SQL } from "drizzle-orm";
import {
  alias,
  integer,
  PgDialect,
  pgTable,
  pgView,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import * as DateTime from "effect/DateTime";
import { pipe } from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";
import * as Compile from "../src/Compile.ts";

const post = pgTable("post", {
  id: uuid("id").primaryKey(),
  title: text("title").notNull(),
  rank: integer("rank"),
  publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
  authorId: text("author_id"),
});
const author = pgTable("author", { id: text("id").primaryKey(), name: text("name").notNull() });
const meta = pgTable("post_meta", { postId: uuid("post_id").notNull(), note: text("note") });
const parent = alias(post, "parent");

interface Author {
  readonly id: string;
  readonly name: string;
}
interface Post {
  readonly id: string;
  readonly title: string;
  readonly rank: Option.Option<number>;
  readonly publishedAt: Option.Option<DateTime.Utc>;
  readonly authorId: Option.Option<string>;
  readonly meta: Option.Option<{ readonly note: Option.Option<string> }>;
  readonly author: ReadonlyArray<Author>;
  readonly parent: ReadonlyArray<{ readonly id: string; readonly rank: Option.Option<number> }>;
}

const target: Compile.Target = {
  fields: {
    ...getColumns(post),
    meta: Compile.nested(meta, sql`${meta.postId} = ${post.id}`, {
      fields: { note: meta.note },
    }),
  },
  relationships: () => ({
    author: {
      from: author,
      on: sql`${author.id} = ${post.authorId}`,
      target: { fields: getColumns(author) },
    },
    parent: {
      from: parent,
      on: sql`${parent.id}::text = ${post.authorId}`,
      target: { fields: { id: parent.id, rank: parent.rank } },
    },
  }),
};

const dialect = new PgDialect();
const fields = Query.fields<Post>();

const compiled = (query: Query.Query<Post>, options?: Compile.Options) =>
  Result.getOrThrowWith(Compile.compile(query, target, options), (error) => error);

const render = (fragment: SQL) => dialect.sqlToQuery(fragment);

const whereOf = (query: Query.Query<Post>, options?: Compile.Options) =>
  render(Option.getOrElse(compiled(query, options).where, () => expect.unreachable("no where")));

const whereSql = (current: Compile.Compiled) =>
  render(Option.getOrElse(current.where, () => expect.unreachable("no where")));

/** A filter over fields `Post` doesn't declare, as a decoded request could carry. */
const raw = (expr: Query.Expr): Query.Filter<Post> => expr;

/** A filter of a tag this module doesn't know, as a later effect-ext minor has. */
const unknownFilter: Query.Expr = Object.assign(fields.contains("title", ""), { _tag: "Relate" });

const failure = (query: Query.Query<Post>, options?: Compile.Options) =>
  Result.match(Compile.compile(query, target, options), {
    onSuccess: () => expect.unreachable("expected a CompileError"),
    onFailure: (error) => ({ reason: error.reason, path: error.path, message: error.message }),
  });

describe("Compile.compile", () => {
  it("leaves an unfiltered query without a WHERE", () => {
    const compiledResult = compiled(pipe(Query.make<Post>(), Query.skip(2), Query.take(3)));
    expect(Option.isNone(compiledResult.where)).toBe(true);
    expect(compiledResult.orderBy).toEqual([]);
    expect(compiledResult.offset).toBe(2);
    expect(compiledResult.limit).toEqual(Option.some(3));
  });

  it("compares strings by code point and binds through the column", () => {
    expect(whereOf(Query.where(Query.make<Post>(), fields.gt("title", "m"))).sql).toBe(
      '("post"."title")::text COLLATE "C" > $1',
    );
    expect(whereOf(Query.where(Query.make<Post>(), fields.eq("rank", 3))).sql).toBe(
      '"post"."rank" = $1',
    );
  });

  it("reads a uuid as text for equality and lists", () => {
    const eq = whereOf(Query.where(Query.make<Post>(), fields.eq("id", "x")));
    expect(eq.sql).toBe('("post"."id")::text = $1');
    const list = whereOf(Query.where(Query.make<Post>(), fields.oneOf("id", ["a", "b"])));
    expect(list.sql).toBe('("post"."id")::text in ($1, $2)');
    expect(list.params).toEqual(["a", "b"]);
  });

  it("pushes Not to the leaves, two-valued", () => {
    const where = whereOf(
      Query.where(
        Query.make<Post>(),
        Query.not(Query.and(fields.eq("rank", 1), fields.isSome("rank"))),
      ),
    );
    expect(where.sql).toBe('(("post"."rank" = $1) is not true or "post"."rank" is null)');
    expect(whereOf(Query.where(Query.make<Post>(), Query.not(Query.or<Post>()))).sql).toBe("true");
    expect(whereOf(Query.where(Query.make<Post>(), fields.oneOf("rank", []))).sql).toBe("false");
  });

  it("renders text tests without LIKE", () => {
    const where = whereOf(
      Query.where(
        Query.make<Post>(),
        Query.or(
          fields.contains("title", "%"),
          fields.startsWith("title", "a"),
          fields.endsWith("title", "z"),
        ),
      ),
    );
    expect(where.sql).toBe(
      '(strpos(("post"."title")::text, $1) > 0 or starts_with(("post"."title")::text, $2) or right(("post"."title")::text, char_length($3)) = $4)',
    );
  });

  it("encodes a DateTime as a Date, or as the caller says", () => {
    const at = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
    const query = Query.where(Query.make<Post>(), fields.lt("publishedAt", at));
    expect(whereOf(query).params).toEqual(["2026-01-01T00:00:00.000Z"]);
    expect(whereOf(query, { encode: () => "epoch" }).params).toEqual(["epoch"]);
  });

  it("compiles Exists as a correlated subquery, aliasing a self-join", () => {
    const where = whereOf(
      Query.where(
        Query.make<Post>(),
        Query.and(
          fields.exists("author", Query.fields<Author>().eq("name", "Ada")),
          Query.not(fields.exists("parent", Query.all)),
        ),
      ),
    );
    expect(where.sql).toBe(
      '(exists (select 1 from "author" where "author"."id" = "post"."author_id" and "author"."name" = $1) and not exists (select 1 from "post" as "parent" where "parent"."id"::text = "post"."author_id" and true))',
    );
  });

  it("reads a nested struct's field through a scalar subquery", () => {
    const compiledResult = compiled(
      pipe(
        Query.make<Post>(),
        Query.where(fields.isNone("meta.note")),
        Query.orderBy(fields.desc("meta.note")),
      ),
    );
    expect(whereSql(compiledResult).sql).toBe(
      '(select "post_meta"."note" from "post_meta" where "post_meta"."post_id" = "post"."id") is null',
    );
    expect(render(compiledResult.orderBy[0] ?? sql``).sql).toBe(
      '((select "post_meta"."note" from "post_meta" where "post_meta"."post_id" = "post"."id"))::text COLLATE "C" desc nulls last',
    );
  });

  it("closes the order on the tiebreak and starts a page after a cursor", () => {
    const query = Query.orderBy(fields.desc("rank"))(Query.make<Post>());
    const compiledResult = compiled(query, {
      tiebreak: ["title"],
      after: { rank: Option.some(3), title: Option.some("m") },
    });
    expect(compiledResult.orderBy.map((term) => render(term).sql)).toEqual([
      '"post"."rank" desc nulls last',
      '("post"."title")::text COLLATE "C" asc',
    ]);
    expect(whereSql(compiledResult).sql).toBe(
      '((("post"."rank" < $1 or "post"."rank" is null)) or ("post"."rank" = $2 and ("post"."title")::text COLLATE "C" > $3))',
    );
    const fromNone = compiled(query, {
      tiebreak: ["title"],
      after: { rank: Option.none(), title: Option.some("m") },
    });
    expect(whereSql(fromNone).sql).toBe(
      '((false) or ("post"."rank" is null and ("post"."title")::text COLLATE "C" > $1))',
    );
    const ascending = compiled(Query.orderBy(fields.asc("rank"))(Query.make<Post>()), {
      after: { rank: Option.none() },
    });
    expect(whereSql(ascending).sql).toBe('(("post"."rank" is not null))');
    expect(whereSql(compiled(Query.make<Post>(), { after: {} })).sql).toBe("false");
  });

  it("sorts a key that can't be NULL without a NULLS clause", () => {
    const query = Query.orderBy(fields.desc("title"), fields.asc("rank"))(Query.make<Post>());
    expect(compiled(query).orderBy.map((term) => render(term).sql)).toEqual([
      '("post"."title")::text COLLATE "C" desc',
      '"post"."rank" asc nulls first',
    ]);
    expect(compiled(query, { notNull: ["rank"] }).orderBy.map((term) => render(term).sql)).toEqual([
      '("post"."title")::text COLLATE "C" desc',
      '"post"."rank" asc',
    ]);
  });

  it("trusts no view column's notNull, which a left join can break", () => {
    const view = pgView("post_view").as((qb) =>
      qb.select({ id: post.id, title: post.title }).from(post),
    );
    const viewTarget: Compile.Target = { fields: getColumns(view) };
    const query = Query.orderBy(fields.asc("title"))(Query.make<Post>());
    const orderOf = (options?: Compile.Options) =>
      Result.match(Compile.compile(query, viewTarget, options), {
        onFailure: (error) => expect.unreachable(error.message),
        onSuccess: (current) => current.orderBy.map((term) => render(term).sql),
      });
    expect(orderOf()).toEqual(['("post_view"."title")::text COLLATE "C" asc nulls first']);
    expect(orderOf({ notNull: ["title"] })).toEqual([
      '("post_view"."title")::text COLLATE "C" asc',
    ]);
  });

  it("leads a page with a bound on the first key an index can seek to", () => {
    const ascending = compiled(Query.orderBy(fields.asc("rank"))(Query.make<Post>()), {
      tiebreak: ["title"],
      after: { rank: Option.some(3), title: Option.some("m") },
    });
    expect(whereSql(ascending).sql).toBe(
      '"post"."rank" >= $1 and (("post"."rank" > $2) or ("post"."rank" = $3 and ("post"."title")::text COLLATE "C" > $4))',
    );
    const descending = compiled(Query.orderBy(fields.desc("title"))(Query.make<Post>()), {
      after: { title: Option.some("m") },
    });
    expect(whereSql(descending).sql).toBe(
      '("post"."title")::text COLLATE "C" <= $1 and (((("post"."title")::text COLLATE "C" < $2 or "post"."title" is null)))',
    );
  });

  it("fails on what the target lacks", () => {
    expect(
      failure(
        Query.where(Query.make<Post>(), raw({ _tag: "Compare", field: "x", op: "eq", value: "a" })),
      ),
    ).toEqual({ reason: "UnknownField", path: "x", message: "UnknownField: x" });
    expect(failure(Query.where(Query.make<Post>(), Query.exists("nope", Query.all)))).toMatchObject(
      { reason: "UnknownRelationship", path: "nope" },
    );
    expect(
      failure(
        Query.where(
          Query.make<Post>(),
          raw({ _tag: "Compare", field: "meta", op: "eq", value: "a" }),
        ),
      ),
    ).toMatchObject({ reason: "NotAValue", path: "meta" });
    expect(
      failure(
        Query.where(
          Query.make<Post>(),
          raw({ _tag: "Compare", field: "meta.x", op: "eq", value: "a" }),
        ),
      ),
    ).toMatchObject({ reason: "UnknownField", path: "meta.x" });
    expect(
      failure(
        Query.where(
          Query.make<Post>(),
          raw({ _tag: "Compare", field: "title", op: "eq", value: { at: 0 } }),
        ),
      ),
    ).toMatchObject({ reason: "UnsupportedValue", path: "title" });
    expect(
      failure(
        Query.where(Query.make<Post>(), raw({ _tag: "In", field: "title", values: [{ at: 0 }] })),
      ),
    ).toMatchObject({ reason: "UnsupportedValue", path: "title" });
    expect(failure(Query.where(Query.make<Post>(), Query.not(raw(unknownFilter))))).toMatchObject({
      reason: "UnsupportedFilter",
      path: "title",
    });
    expect(failure(Query.make<Post>(), { tiebreak: ["nope"] })).toMatchObject({
      reason: "UnknownField",
    });
    expect(
      Result.isFailure(
        Compile.compile(Query.where(Query.make<Post>(), Query.exists("author", Query.all)), {
          fields: getColumns(post),
        }),
      ),
    ).toBe(true);
  });
});

describe("Compile.cursor", () => {
  it("reads the sort and tiebreak paths as Query.run does", () => {
    const query = Query.orderBy(fields.asc("meta.note"), fields.desc("rank"))(Query.make<Post>());
    const record: Post = {
      id: "p-1",
      title: "t",
      rank: Option.none(),
      publishedAt: Option.none(),
      authorId: Option.none(),
      meta: Option.some({ note: Option.some("n") }),
      author: [],
      parent: [],
    };
    expect(Compile.cursor(query, record, ["id"])).toEqual({
      "meta.note": Option.some("n"),
      rank: Option.none(),
      id: Option.some("p-1"),
    });
    expect(Compile.cursor(query, { ...record, meta: Option.none() })).toEqual({
      "meta.note": Option.none(),
      rank: Option.none(),
    });
  });
});
