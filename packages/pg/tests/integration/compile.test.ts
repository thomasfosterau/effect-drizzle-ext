/**
 * Core's `./Compile` against PostgreSQL, over `TEMPORARY` tables: every
 * compiled query selects the rows `Query.run` returns over the same records,
 * in the same order, through `Option` fields, code-point strings, a `uuid`,
 * `Exists` both ways along a relationship and across an alias, a nested struct
 * in a joined table, the window, and keyset pages.
 *
 * @module packages/pg/tests/integration/compile
 */

import * as Compile from "@thomasfosterau/effect-drizzle-ext/Compile";
import * as Query from "@thomasfosterau/effect-ext/Query";
import { sql } from "drizzle-orm";
import {
  alias,
  bigint,
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { describe, expect } from "vite-plus/test";
import { makePgDatabase } from "../../src/PgDatabase.ts";
import { makeTestTransaction } from "../../src/Testing.ts";
import { integrationLayerWith } from "./database-url.ts";

const database = makePgDatabase({ relations: {}, key: "Database" });
const { CurrentTransaction } = database;
const { inTestTransaction } = makeTestTransaction(database);

const person = pgTable("compile_person", {
  id: text("id").notNull(),
  name: text("name").notNull(),
  nickname: text("nickname"),
  city: text("city"),
  postcode: text("postcode"),
});

const work = pgTable("compile_work", {
  id: text("id").notNull(),
  title: text("title").notNull(),
  rating: integer("rating"),
  authorId: text("author_id"),
  publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
  uid: uuid("uid").notNull(),
  score: bigint("score", { mode: "bigint" }).notNull(),
  featured: boolean("featured").notNull(),
});

const workMeta = pgTable("compile_work_meta", {
  workId: text("work_id").notNull(),
  note: text("note"),
});

const workCite = pgTable("compile_work_cite", {
  fromId: text("from_id").notNull(),
  toId: text("to_id").notNull(),
});

const cited = alias(work, "cited");

interface Person {
  readonly id: string;
  readonly name: string;
  readonly nickname: Option.Option<string>;
  readonly address: {
    readonly city: Option.Option<string>;
    readonly postcode: Option.Option<string>;
  };
}

interface Work {
  readonly id: string;
  readonly title: string;
  readonly rating: Option.Option<number>;
  readonly authorId: Option.Option<string>;
  readonly publishedAt: Option.Option<DateTime.Utc>;
  readonly uid: string;
  readonly score: bigint;
  readonly featured: boolean;
  readonly meta: Option.Option<{ readonly note: Option.Option<string> }>;
  readonly author: ReadonlyArray<Person>;
  readonly cites: ReadonlyArray<Work>;
}

const instant = (iso: string) => DateTime.makeUnsafe(iso);

const people: ReadonlyArray<Person> = [
  {
    id: "u-1",
    name: "Ada",
    nickname: Option.some("countess"),
    address: { city: Option.some("London"), postcode: Option.none() },
  },
  {
    id: "u-2",
    name: "alan",
    nickname: Option.none(),
    address: { city: Option.some("Manchester"), postcode: Option.some("M1") },
  },
  {
    id: "u-3",
    name: "Émilie",
    nickname: Option.none(),
    address: { city: Option.none(), postcode: Option.none() },
  },
];

const baseWorks = [
  {
    id: "w-1",
    title: "Notes",
    rating: Option.some(5),
    authorId: Option.some("u-1"),
    publishedAt: Option.some(instant("1843-09-01T00:00:00Z")),
    uid: "00000000-0000-4000-8000-000000000001",
    score: 10n,
    featured: true,
    meta: Option.some({ note: Option.some("first program") }),
  },
  {
    id: "w-2",
    title: "On Computable Numbers",
    rating: Option.some(5),
    authorId: Option.some("u-2"),
    publishedAt: Option.some(instant("1936-11-12T00:00:00Z")),
    uid: "00000000-0000-4000-8000-000000000002",
    score: 9_007_199_254_740_993n,
    featured: false,
    meta: Option.some({ note: Option.none() }),
  },
  {
    id: "w-3",
    title: "anonymous draft",
    rating: Option.none(),
    authorId: Option.none(),
    publishedAt: Option.none(),
    uid: "00000000-0000-4000-8000-000000000003",
    score: -3n,
    featured: false,
    meta: Option.none(),
  },
  {
    id: "w-4",
    title: "Institutions",
    rating: Option.some(-1),
    authorId: Option.some("u-3"),
    publishedAt: Option.some(instant("1740-01-01T00:00:00Z")),
    uid: "00000000-0000-4000-8000-000000000004",
    score: 0n,
    featured: true,
    meta: Option.some({ note: Option.some("Émilie's") }),
  },
  {
    id: "w-5",
    title: "Computing Machinery",
    rating: Option.some(3),
    authorId: Option.some("u-2"),
    publishedAt: Option.some(instant("1950-10-01T00:00:00Z")),
    uid: "00000000-0000-4000-8000-000000000005",
    score: 10n,
    featured: true,
    meta: Option.none(),
  },
] as const;

const citations: ReadonlyArray<readonly [string, string]> = [
  ["w-2", "w-1"],
  ["w-5", "w-2"],
  ["w-5", "w-1"],
];

const authorOf = (id: Option.Option<string>) =>
  Array.filter(people, (part) => Option.contains(id, part.id));

/** The works as `Query.run` sees them, with each relationship embedded. */
const works: ReadonlyArray<Work> = Array.map(baseWorks, (baseWork) => ({
  ...baseWork,
  author: authorOf(baseWork.authorId),
  get cites(): ReadonlyArray<Work> {
    return Array.filter(works, (to) =>
      Array.some(citations, ([fromId, toId]) => fromId === baseWork.id && toId === to.id),
    );
  },
}));

/** Persons with their works embedded, as the inverse of `author`. */
interface PersonWithWorks extends Person {
  readonly works: ReadonlyArray<Work>;
}
const peopleWithWorks: ReadonlyArray<PersonWithWorks> = Array.map(people, (part) => ({
  ...part,
  works: Array.filter(works, (writer) => Option.contains(writer.authorId, part.id)),
}));

const personTarget: Compile.Target = {
  fields: {
    id: person.id,
    name: person.name,
    nickname: person.nickname,
    "address.city": person.city,
    "address.postcode": person.postcode,
  },
  relationships: () => ({
    works: { from: work, on: sql`${work.authorId} = ${person.id}`, target: workTarget },
  }),
};

const workTarget: Compile.Target = {
  fields: {
    id: work.id,
    title: work.title,
    rating: work.rating,
    authorId: work.authorId,
    publishedAt: work.publishedAt,
    uid: work.uid,
    score: work.score,
    featured: work.featured,
    meta: Compile.nested(workMeta, sql`${workMeta.workId} = ${work.id}`, {
      fields: { note: workMeta.note },
    }),
  },
  relationships: () => ({
    author: { from: person, on: sql`${person.id} = ${work.authorId}`, target: personTarget },
    cites: {
      from: cited,
      on: sql`exists (select 1 from ${workCite} where ${workCite.fromId} = ${work.id} and ${workCite.toId} = ${cited.id})`,
      target: {
        fields: { id: cited.id, title: cited.title, rating: cited.rating },
      },
    },
  }),
};

const seed = Effect.fn("compile.seed")(function* () {
  const tx = yield* CurrentTransaction;
  yield* tx.execute(sql`
    CREATE TEMPORARY TABLE compile_person (
      id text NOT NULL, name text NOT NULL, nickname text, city text, postcode text)`);
  yield* tx.execute(sql`
    CREATE TEMPORARY TABLE compile_work (
      id text NOT NULL, title text NOT NULL, rating integer, author_id text,
      published_at timestamptz, uid uuid NOT NULL, score bigint NOT NULL, featured boolean NOT NULL)`);
  yield* tx.execute(
    sql`CREATE TEMPORARY TABLE compile_work_meta (work_id text NOT NULL, note text)`,
  );
  yield* tx.execute(
    sql`CREATE TEMPORARY TABLE compile_work_cite (from_id text NOT NULL, to_id text NOT NULL)`,
  );
  yield* tx.insert(person).values(
    Array.map(people, (part) => ({
      id: part.id,
      name: part.name,
      nickname: Option.getOrNull(part.nickname),
      city: Option.getOrNull(part.address.city),
      postcode: Option.getOrNull(part.address.postcode),
    })),
  );
  yield* tx.insert(work).values(
    Array.map(baseWorks, (baseWork) => ({
      id: baseWork.id,
      title: baseWork.title,
      rating: Option.getOrNull(baseWork.rating),
      authorId: Option.getOrNull(baseWork.authorId),
      publishedAt: Option.getOrNull(Option.map(baseWork.publishedAt, DateTime.toDateUtc)),
      uid: baseWork.uid,
      score: baseWork.score,
      featured: baseWork.featured,
    })),
  );
  yield* tx.insert(workMeta).values(
    Array.flatMap(baseWorks, (baseWork) =>
      Array.fromOption(
        Option.map(baseWork.meta, (meta) => ({
          workId: baseWork.id,
          note: Option.getOrNull(meta.note),
        })),
      ),
    ),
  );
  yield* tx.insert(workCite).values(Array.map(citations, ([fromId, toId]) => ({ fromId, toId })));
});

const run = <A, E>(effect: Effect.Effect<A, E, "Database" | "Database/CurrentTransaction">) =>
  inTestTransaction(Effect.andThen(seed(), effect));

const compiled = <A>(query: Query.Query<A>, target: Compile.Target, options: Compile.Options) =>
  Result.getOrThrowWith(
    Compile.compile(query, target, { tiebreak: ["id"], ...options }),
    (error) => error,
  );

const selectWorks = Effect.fn("compile.selectWorks")(function* (
  query: Query.Query<Work>,
  options: Compile.Options = {},
) {
  const tx = yield* CurrentTransaction;
  const compiledResult = compiled(query, workTarget, options);
  const base = tx
    .select({ id: work.id })
    .from(work)
    .where(Option.getOrUndefined(compiledResult.where))
    .orderBy(...compiledResult.orderBy)
    .offset(compiledResult.offset)
    .$dynamic();
  const found = yield* Option.match(compiledResult.limit, {
    onNone: () => base,
    onSome: (count) => base.limit(count),
  });

  return Array.map(found, (result) => result.id);
});

const selectPeople = Effect.fn("compile.selectPeople")(function* (
  query: Query.Query<PersonWithWorks>,
) {
  const tx = yield* CurrentTransaction;
  const compiledResult = compiled(query, personTarget, {});
  const found = yield* tx
    .select({ id: person.id })
    .from(person)
    .where(Option.getOrUndefined(compiledResult.where))
    .orderBy(...compiledResult.orderBy);

  return Array.map(found, (result) => result.id);
});

const firstFields = Query.fields<Work>();
const secondFields = Query.fields<PersonWithWorks>();

/** `Query.run`'s rows, closed on `id` as the compiled order is. */
const expected = <A extends { readonly id: string }>(
  query: Query.Query<A>,
  records: ReadonlyArray<A>,
) =>
  Array.map(
    Query.run(Query.orderBy<A>({ field: "id", direction: "asc" })(query), records),
    (value) => value.id,
  );

const workQueries: ReadonlyArray<Query.Query<Work>> = [
  Query.make<Work>(),
  pipe(Query.make<Work>(), Query.where(firstFields.eq("rating", 5))),
  pipe(Query.make<Work>(), Query.where(firstFields.ne("rating", 5))),
  pipe(Query.make<Work>(), Query.where(Query.not(firstFields.eq("rating", 5)))),
  pipe(Query.make<Work>(), Query.where(firstFields.gt("rating", 0))),
  pipe(Query.make<Work>(), Query.where(Query.not(firstFields.lte("rating", 3)))),
  pipe(Query.make<Work>(), Query.where(firstFields.oneOf("rating", [3, -1]))),
  pipe(Query.make<Work>(), Query.where(Query.not(firstFields.oneOf("rating", [3, -1])))),
  pipe(Query.make<Work>(), Query.where(firstFields.oneOf("rating", []))),
  pipe(Query.make<Work>(), Query.where(firstFields.isSome("authorId"))),
  pipe(Query.make<Work>(), Query.where(firstFields.isNone("authorId"))),
  pipe(Query.make<Work>(), Query.where(firstFields.gt("title", "On"))),
  pipe(Query.make<Work>(), Query.where(firstFields.lt("title", "a"))),
  pipe(Query.make<Work>(), Query.where(firstFields.contains("title", "Comput"))),
  pipe(Query.make<Work>(), Query.where(firstFields.startsWith("title", "In"))),
  pipe(Query.make<Work>(), Query.where(firstFields.endsWith("title", "draft"))),
  pipe(Query.make<Work>(), Query.where(Query.not(firstFields.contains("title", "o")))),
  pipe(
    Query.make<Work>(),
    Query.where(firstFields.eq("uid", "00000000-0000-4000-8000-000000000002")),
  ),
  pipe(Query.make<Work>(), Query.where(firstFields.eq("uid", "not-a-uuid"))),
  pipe(Query.make<Work>(), Query.where(firstFields.ne("uid", "not-a-uuid"))),
  pipe(Query.make<Work>(), Query.where(firstFields.gte("score", 10n))),
  pipe(Query.make<Work>(), Query.where(firstFields.eq("featured", true))),
  pipe(
    Query.make<Work>(),
    Query.where(firstFields.lt("publishedAt", instant("1900-01-01T00:00:00Z"))),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(Query.not(firstFields.gt("publishedAt", instant("1900-01-01T00:00:00Z")))),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(Query.or(firstFields.eq("featured", false), firstFields.isNone("rating"))),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(
      Query.not(Query.and(firstFields.eq("featured", true), firstFields.gt("rating", 4))),
    ),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(Query.not(Query.or(firstFields.eq("rating", 5), firstFields.isNone("rating")))),
  ),
  pipe(Query.make<Work>(), Query.where(Query.or<Work>())),
  pipe(Query.make<Work>(), Query.where(Query.not(Query.or<Work>()))),
  pipe(Query.make<Work>(), Query.where(Query.not<Work>(Query.all))),
  pipe(Query.make<Work>(), Query.where(firstFields.isSome("meta.note"))),
  pipe(Query.make<Work>(), Query.where(firstFields.isNone("meta.note"))),
  pipe(Query.make<Work>(), Query.where(firstFields.contains("meta.note", "program"))),
  pipe(Query.make<Work>(), Query.where(Query.not(firstFields.contains("meta.note", "program")))),
  pipe(
    Query.make<Work>(),
    Query.where(firstFields.exists("author", Query.fields<Person>().eq("name", "alan"))),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(Query.not(firstFields.exists("author", Query.fields<Person>().eq("name", "alan")))),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(firstFields.exists("author", Query.fields<Person>().isSome("address.postcode"))),
  ),
  pipe(
    Query.make<Work>(),
    Query.where(firstFields.exists("cites", Query.fields<Work>().eq("id", "w-1"))),
  ),
  pipe(Query.make<Work>(), Query.where(firstFields.exists("cites", Query.all))),
  pipe(Query.make<Work>(), Query.where(Query.not(firstFields.exists("cites", Query.all)))),
  pipe(Query.make<Work>(), Query.orderBy(firstFields.desc("rating"))),
  pipe(Query.make<Work>(), Query.orderBy(firstFields.asc("rating"))),
  pipe(Query.make<Work>(), Query.orderBy(firstFields.asc("title"))),
  pipe(
    Query.make<Work>(),
    Query.orderBy(firstFields.desc("publishedAt"), firstFields.asc("score")),
  ),
  pipe(Query.make<Work>(), Query.orderBy(firstFields.asc("meta.note"))),
  pipe(Query.make<Work>(), Query.orderBy(firstFields.desc("featured"), firstFields.desc("score"))),
  pipe(Query.make<Work>(), Query.orderBy(firstFields.asc("title")), Query.skip(1), Query.take(2)),
  pipe(Query.make<Work>(), Query.where(firstFields.gt("rating", 0)), Query.take(1)),
  pipe(Query.make<Work>(), Query.skip(10)),
];

const personQueries: ReadonlyArray<Query.Query<PersonWithWorks>> = [
  pipe(
    Query.make<PersonWithWorks>(),
    Query.where(secondFields.exists("works", firstFields.eq("featured", true))),
  ),
  pipe(
    Query.make<PersonWithWorks>(),
    Query.where(Query.not(secondFields.exists("works", Query.all))),
  ),
  pipe(
    Query.make<PersonWithWorks>(),
    Query.where(
      secondFields.exists(
        "works",
        firstFields.exists("cites", Query.fields<Work>().eq("id", "w-1")),
      ),
    ),
  ),
  pipe(Query.make<PersonWithWorks>(), Query.where(secondFields.eq("address.city", "London"))),
  pipe(
    Query.make<PersonWithWorks>(),
    Query.where(Query.not(secondFields.eq("address.city", "London"))),
  ),
  pipe(Query.make<PersonWithWorks>(), Query.orderBy(secondFields.asc("name"))),
  pipe(Query.make<PersonWithWorks>(), Query.orderBy(secondFields.desc("address.city"))),
];

integrationLayerWith(
  database,
  Layer.empty,
)((it) => {
  describe("Compile.compile", () => {
    it.effect("selects the works Query.run returns, in its order", () =>
      run(
        Effect.forEach(
          workQueries,
          (query) =>
            Effect.map(selectWorks(query), (ids) => expect(ids).toEqual(expected(query, works))),
          { concurrency: 1, discard: true },
        ),
      ),
    );

    it.effect("selects the people Query.run returns, through inverse and nested Exists", () =>
      run(
        Effect.forEach(
          personQueries,
          (query) =>
            Effect.map(selectPeople(query), (ids) =>
              expect(ids).toEqual(expected(query, peopleWithWorks)),
            ),
          { concurrency: 1, discard: true },
        ),
      ),
    );

    it.effect("pages by cursor to the rows after each one", () => {
      const sorted = [
        pipe(Query.make<Work>(), Query.orderBy(firstFields.desc("rating"))),
        pipe(Query.make<Work>(), Query.orderBy(firstFields.asc("rating"))),
        pipe(
          Query.make<Work>(),
          Query.orderBy(firstFields.asc("meta.note"), firstFields.desc("publishedAt")),
        ),
        pipe(
          Query.make<Work>(),
          Query.where(firstFields.ne("title", "x")),
          Query.orderBy(firstFields.asc("title")),
        ),
      ];
      return run(
        Effect.forEach(
          sorted,
          (query) => {
            const all = Query.run(Query.orderBy(firstFields.asc("id"))(query), works);
            return Effect.forEach(
              all,
              (record, index) =>
                Effect.map(
                  selectWorks(query, { after: Compile.cursor(query, record, ["id"]) }),
                  (ids) =>
                    expect(ids).toEqual(Array.map(all.slice(index + 1), (result) => result.id)),
                ),
              { concurrency: 1, discard: true },
            );
          },
          { concurrency: 1, discard: true },
        ),
      );
    });
  });
});
