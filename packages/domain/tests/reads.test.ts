/**
 * `Reads` without a database: a fake select surface records the SQL each read
 * compiles and returns canned rows, so the in-memory finish, the locale
 * lookup's candidates and the failure mapping can be checked on their own.
 * The integration suite runs effect-domain's conformance suite on PostgreSQL.
 *
 * @module packages/domain/tests/reads
 */

import { it } from "@effect/vitest";
import { dbColumn } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import { Aggregate, Ontology, Read, Type } from "@thomasfosterau/effect-domain";
import * as Testing from "@thomasfosterau/effect-domain/Testing";
import * as Query from "@thomasfosterau/effect-ext/Query";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { pipe } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { ConnectionError, SqlError } from "effect/sql/SqlError";
import { describe, expect } from "vite-plus/test";
import { OntologyTree, Reads } from "@thomasfosterau/effect-drizzle-ext-domain";
import {
  noticeStorage,
  personStorage,
  ReadNotice,
  ReadPerson,
  readPartition,
  readWorkStorage,
} from "./fixtures/schema.ts";

const { reads } = Testing.readConformance;
const storage = [personStorage, readWorkStorage, noticeStorage];
const dialect = new PgDialect();

type Raw = Readonly<Record<string, unknown>>;

interface Recorded {
  readonly columns: ReadonlyArray<string>;
  readonly query: { readonly sql: string; readonly params: ReadonlyArray<unknown> };
}

/**
 * A select surface whose query records what it selects and renders, and
 * answers `rows`, or fails with `failure`.
 */
const fakeHandle = (
  rows: ReadonlyArray<Raw>,
  recorded: Array<Recorded>,
  failure: Option.Option<SqlError> = Option.none(),
): Reads.Selector => ({
  select: (fields) => ({
    from: (source) => {
      const chain = (
        where: SQL | undefined,
      ): ReturnType<Reads.Selector["select"]> extends {
        readonly from: (source: SQL) => infer C;
      }
        ? C
        : never =>
        Object.assign(
          Effect.suspend(() => {
            recorded.push({
              columns: Record.keys(fields),
              query: dialect.sqlToQuery(sql`select 1 from ${source} where ${where ?? sql`true`}`),
            });
            return Option.match(failure, {
              onNone: () => Effect.succeed(rows),
              onSome: Effect.fail,
            });
          }),
          {
            where: (condition: SQL | undefined) => chain(condition),
            orderBy: () => chain(where),
            offset: () => chain(where),
            limit: () => chain(where),
          },
        );
      return chain(undefined);
    },
  }),
});

const optionsWith = (
  rows: ReadonlyArray<Raw>,
  recorded: Array<Recorded>,
  failure?: SqlError,
): Reads.Options<never> => ({
  storage,
  readHandle: Effect.succeed(fakeHandle(rows, recorded, Option.fromUndefinedOr(failure))),
});

/** A raw selected `Work` row, as the views hand it back. */
const work = (id: string, title: string, rating: number, parts: Raw = {}): Raw => ({
  id,
  type: "Work",
  title,
  rating,
  author: "u-1",
  publishedAt: null,
  ...parts,
});

/** A raw selected `Article` row. */
const article = (id: string, words: number): Raw => ({
  ...work(id, id, 3),
  // The read's own filter, which SQL answers once the plan goes to memory.
  __part0: true,
  type: "Article",
  words,
  cites: [],
});

const works = Query.fields<Read.RowOf<typeof reads.Works>>();

describe("Reads.layer", () => {
  it.effect("answers in SQL alone when no in-memory computed field is filtered or sorted", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = [];
      const rows = yield* Read.run(
        reads.Works,
        {},
        pipe(Query.make(), Query.where(works.gte("rating", 4))),
      ).pipe(
        Effect.provide(
          Reads.layer(reads.Works, optionsWith([work("w-1", "Engines", 5)], recorded)),
        ),
      );
      expect(Array.map(rows, (row) => [row.id, row.shouted])).toEqual([["w-1", "ENGINES"]]);
      expect(recorded[0]?.columns).not.toContain("__part0");
      expect(recorded[0]?.query.sql).toContain('"rows"."rating" >=');
    }),
  );

  it.effect("runs the narrowed query without reapplying the read's own filter", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = [];
      yield* Read.run(reads.ByAuthor, { author: "u-1" }, Query.make()).pipe(
        Effect.provide(Reads.layer(reads.ByAuthor, optionsWith([], recorded))),
      );
      expect(recorded[0]?.query.params).toEqual(["u-1"]);
    }),
  );

  it.effect("binds JSON path segments containing SQL and text-array punctuation", () =>
    Effect.gen(function* () {
      const keys = ["'", '"', ",", "{", "}", "\\"] as const;
      const PunctuationPerson = Type.make("Person", {
        fields: {
          ...ReadPerson.fields,
          address: dbColumn(
            Schema.Struct({
              "'": Schema.String,
              '"': Schema.String,
              ",": Schema.String,
              "{": Schema.String,
              "}": Schema.String,
              "\\": Schema.String,
            }),
            { column: "address", pg: "jsonb", notNull: true },
          ),
        },
      });
      const partition = Aggregate.partition(Ontology.make([PunctuationPerson]), {
        roots: [PunctuationPerson],
      });
      const recorded: Array<Recorded> = [];
      yield* Read.run(reads.People, {}, Query.make()).pipe(
        Effect.provide(
          Reads.layer(reads.People, {
            ...optionsWith([], recorded),
            storage: [
              {
                ...personStorage,
                tree: OntologyTree.make({
                  root: PunctuationPerson,
                  members: partition.members(PunctuationPerson),
                }),
              },
            ],
          }),
        ),
      );
      const { sql: text, params } = recorded[0]?.query ?? { sql: "", params: [] };
      expect(params).toEqual(keys);
      expect(text.match(/#>> array\[\$\d+\]::text\[\]/g)).toEqual(
        Array.map(keys, (_, index) => `#>> array[$${index + 1}]::text[]`),
      );
    }),
  );

  it.effect("finishes a filter on an in-memory computed field with Query.run", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = [];
      const raw = [
        work("w-1", "Engines", 5, { __part0: true }),
        work("w-2", "Notes", 3, { __part0: true }),
        work("w-3", "Notes", 4, { __part0: false }),
      ];
      const query = pipe(
        Query.make<Read.RowOf<typeof reads.Works>>(),
        Query.where(Query.and(works.eq("shouted", "NOTES"), works.gte("rating", 3))),
      );
      const rows = yield* Read.run(reads.Works, {}, query).pipe(
        Effect.provide(Reads.layer(reads.Works, optionsWith(raw, recorded))),
      );
      // `rating >= 3` is a SQL column; `shouted` is evaluated per row.
      expect(Array.map(rows, (row) => row.id)).toEqual(["w-2"]);
      expect(recorded[0]?.columns).toContain("__part0");
      expect(Array.some(rows, (row) => Predicate.hasProperty(row, "__part0"))).toBe(false);
    }),
  );

  it.effect("sorts and windows in memory on an in-memory computed field", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = [];
      const articles = Query.fields<Read.RowOf<typeof reads.Articles>>();
      const rows = yield* Read.run(
        reads.Articles,
        {},
        pipe(Query.make(), Query.orderBy(articles.desc("minutes")), Query.take(1)),
      ).pipe(
        Effect.provide(
          Reads.layer(
            reads.Articles,
            optionsWith([article("a-1", 120), article("a-2", 900)], recorded),
          ),
        ),
      );
      expect(Array.map(rows, (row) => [row.id, row.minutes])).toEqual([["a-2", 5]]);
      expect(recorded[0]?.columns).toContain("__part0");
    }),
  );

  it.effect("looks a locale up through each preference's fallbacks, in order", () =>
    Effect.gen(function* () {
      const recorded: Array<Recorded> = [];
      const rows = yield* Read.run(reads.Notices, {}, Query.make(), {
        locales: ["de-CH-1996", "*", "fr"],
      }).pipe(
        Effect.provide(
          Reads.layer(
            reads.Notices,
            optionsWith(
              [
                { id: "n-1", type: "Notice", headline: "Regen", pinned: false, locale: "de-CH" },
                { id: "n-3", type: "Notice", headline: "Wind", pinned: true, locale: null },
              ],
              recorded,
            ),
          ),
        ),
      );
      expect(Array.map(rows, (row) => row.locale)).toEqual([Option.some("de-CH"), Option.none()]);
      const { sql: text, params } = recorded[0]?.query ?? { sql: "", params: [] };
      expect(text).toContain("left join lateral");
      expect(Array.filter(params, Predicate.isString)).toEqual(
        expect.arrayContaining(["de-ch-1996", "de-ch", "de", "fr"]),
      );
      expect(params.indexOf("de-ch")).toBeLessThan(params.indexOf("fr"));
    }),
  );

  it.effect("maps a retryable driver failure to TransientFailure", () =>
    Effect.gen(function* () {
      const failure = new SqlError({ reason: new ConnectionError({ cause: "connection reset" }) });
      const exit = yield* Effect.exit(
        Read.run(reads.People, {}, Query.make()).pipe(
          Effect.provide(Reads.layer(reads.People, optionsWith([], [], failure))),
        ),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject(Option.some({ _tag: "TransientFailure" }));
    }),
  );

  it.effect("dies with StorageMismatch when no storage holds the read's type", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Read.run(reads.People, {}, Query.make()).pipe(
          Effect.provide(
            Reads.layer(reads.People, {
              storage: [readWorkStorage],
              readHandle: Effect.succeed(fakeHandle([], [])),
            }),
          ),
        ),
      );
      const defect = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
      expect(defect).toMatchObject({ _tag: "StorageMismatch", type: "Person" });
    }),
  );
});

describe("OntologyTree.spec", () => {
  it.effect("gives a type with translatable fields a keyed locale level, and others none", () =>
    Effect.sync(() => {
      const notice = OntologyTree.spec({
        root: ReadNotice,
        members: readPartition.members(ReadNotice),
      }).Notice;
      expect(notice?.keyed?.name).toBe(OntologyTree.LOCALE_KEY);
      expect(Record.keys(notice?.keyed?.columns ?? {})).toEqual([
        "headlineInLocale",
        "localeBase",
        "localeRevision",
        "localeLineage",
      ]);
      const person = OntologyTree.spec({
        root: ReadPerson,
        members: readPartition.members(ReadPerson),
      }).Person;
      expect(person?.keyed).toBeUndefined();
    }),
  );
});
