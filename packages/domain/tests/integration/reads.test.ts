/**
 * `Reads` against PostgreSQL: effect-domain's read conformance suite
 * (`Testing.verifyReads`, locale cases included) over its fixture, stored
 * through `InstanceRepository` on the trees `OntologyTree` derives. The
 * chain mints `uuid` ids, so the fixture's ids are mapped to uuids on the way
 * in and back on the way out. Run with every computed field in SQL, and with
 * none, so the in-memory path answers too.
 *
 * @module packages/domain/tests/integration/reads
 */

import { makeVersionChain } from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import { makeDocumentStore } from "@thomasfosterau/effect-drizzle-ext-pg/Documents";
import { makePgDatabase } from "@thomasfosterau/effect-drizzle-ext-pg/PgDatabase";
import {
  makeTestTransaction,
  testDatabaseLayer,
} from "@thomasfosterau/effect-drizzle-ext-pg/Testing";
import { Aggregate, OpenStatement, Transaction } from "@thomasfosterau/effect-domain";
import * as Testing from "@thomasfosterau/effect-domain/Testing";
import type * as Query from "@thomasfosterau/effect-ext/Query";
import { sql } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  InstanceRepository,
  Reads,
  Transaction as PgTransaction,
} from "@thomasfosterau/effect-drizzle-ext-domain";
import {
  documents,
  noticeStorage,
  personStorage,
  ReadNotice,
  readPartition,
  ReadPerson,
  ReadWork,
  readWorkStorage,
} from "../fixtures/schema.ts";

const { ontology, reads, instances } = Testing.readConformance;

// ── Ids ─────────────────────────────────────────────────────────────────────

const uuids = Record.fromEntries(
  Array.map(instances, ({ id }, index) => [
    id,
    `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  ]),
);
const fixtureIds = Record.fromEntries(
  Array.map(Record.toEntries(uuids), ([id, uuid]) => [uuid, id]),
);

/** `value` with every fixture id `ids` knows swapped for its counterpart. */
const swap = (ids: Record.ReadonlyRecord<string, string>, value: unknown): unknown =>
  Predicate.isString(value)
    ? Option.getOrElse(Record.get(ids, value), () => value)
    : Array.isArray(value)
      ? Array.map(value, (each) => swap(ids, each))
      : value;

/** The filter tree with every fixture id in its values swapped for its uuid. */
const swapExpr = (expr: Query.Expr): Query.Expr =>
  Match.value(expr).pipe(
    Match.tags({
      Compare: (node) => ({ ...node, value: swap(uuids, node.value) }),
      Text: (node) => ({
        ...node,
        // SAFETY: `swap` replaces only strings `uuids` knows and passes every
        // other value through unchanged, so a string input stays a string.
        value: swap(uuids, node.value) as string,
      }),
      In: (node) => ({
        ...node,
        values: Array.map(node.values, (value) => swap(uuids, value)),
      }),
      Exists: (node) => ({ ...node, filter: swapExpr(node.filter) }),
      Not: (node) => ({ ...node, filter: swapExpr(node.filter) }),
      And: (node) => ({ ...node, filters: Array.map(node.filters, swapExpr) }),
      Or: (node) => ({ ...node, filters: Array.map(node.filters, swapExpr) }),
    }),
    Match.orElse((node) => node),
  );

/** A row or instance's relationship fields, and its id, through `ids`. */
const swapRelationships = (
  type: string,
  fields: Record.ReadonlyRecord<string, unknown>,
  ids: Record.ReadonlyRecord<string, string>,
) =>
  Option.match(ontology.get(type), {
    onNone: () => fields,
    onSome: (declared) =>
      Array.reduce(ontology.relationships(declared), fields, (acc, { name }) =>
        Record.has(acc, name) ? { ...acc, [name]: swap(ids, acc[name]) } : acc,
      ),
  });

// ── The backend ─────────────────────────────────────────────────────────────

const database = makePgDatabase({ relations: {}, key: "Database" });
const { CurrentTransaction } = database;

const url = Effect.orDie(Config.Redacted("DATABASE_URL_TEST"));
const databaseLayer = Layer.unwrap(
  Effect.map(url, (value) => testDatabaseLayer(database, { url: value })),
);

const statements = makeDocumentStore({
  table: documents,
  document: Schema.toCodecJson(OpenStatement.Statements),
  CurrentTransaction,
});

const People = Aggregate.forRoot(ReadPerson, {
  partition: readPartition,
  id: Schema.String,
  events: [],
});
const Works = Aggregate.forRoot(ReadWork, {
  partition: readPartition,
  id: Schema.String,
  events: [],
});
const Notices = Aggregate.forRoot(ReadNotice, {
  partition: readPartition,
  id: Schema.String,
  events: [],
});

const repositories = Layer.mergeAll(
  InstanceRepository.layer(People, {
    chain: makeVersionChain({ ...personStorage, CurrentTransaction }),
    statements,
    CurrentTransaction,
  }),
  InstanceRepository.layer(Works, {
    chain: makeVersionChain({ ...readWorkStorage, CurrentTransaction }),
    statements,
    CurrentTransaction,
  }),
  InstanceRepository.layer(Notices, {
    chain: makeVersionChain({ ...noticeStorage, CurrentTransaction }),
    statements,
    CurrentTransaction,
  }),
);

const storage = [personStorage, readWorkStorage, noticeStorage];

/** The conformance reads, each implemented by `Reads`. */
const implementations = (computed: Reads.Options<"Database">["computed"]) => {
  const options = { storage, readHandle: database.readHandle, ...(computed && { computed }) };
  return Layer.mergeAll(
    Reads.layer(reads.People, options),
    Reads.layer(reads.Works, options),
    Reads.layer(reads.ByAuthor, options),
    Reads.layer(reads.PublishedWorks, options),
    Reads.layer(reads.Articles, options),
    Reads.layer(reads.PublishedArticles, options),
    Reads.layer(reads.Notices, options),
  );
};

/** Two of the fixture's three computed fields in SQL; `minutes` stays in memory. */
const inSql: Reads.Options<"Database">["computed"] = {
  shouted: (fields) => sql`upper(${fields["title"]?.sql})`.mapWith(Reads.decoders.text),
  isPublished: (fields) =>
    sql`(${fields["publishedAt"]?.sql}) is not null`.mapWith(Reads.decoders.boolean),
};

const ports = Layer.mergeAll(PgTransaction.layer(database), repositories);
const runtime = ManagedRuntime.make(Layer.provideMerge(ports, databaseLayer));
const { runInTestTransaction } = makeTestTransaction(database);

afterAll(() => runtime.dispose());

/** Saves every fixture instance, its ids mapped to uuids, in the open transaction. */
const seed = Transaction.atomically(
  Effect.forEach(
    instances,
    Effect.fnUntraced(function* ({ id, instance }) {
      const state = {
        ...instance,
        fields: swapRelationships(instance.type, instance.fields, uuids),
      };
      // SAFETY: each fixture instance is of a type its aggregate covers.
      const input = { id: uuids[id] ?? id, expected: Option.none(), state } as never;
      if (instance.type === "Person") {
        yield* People.Repository.use((repository) => repository.save(input));
      } else if (instance.type === "Notice") {
        yield* Notices.Repository.use((repository) => repository.save(input));
      } else {
        yield* Works.Repository.use((repository) => repository.save(input));
      }
    }, Effect.orDie),
    { discard: true, concurrency: 1 },
  ),
);

/** The suite through each read's implementation, its parameters' and query's ids mapped in and its rows' ids mapped back. */
const verify = Testing.verifyReads((read, params, query, options) =>
  Effect.map(
    // SAFETY: every conformance read was declared by `Read.make`, so it carries its service key.
    (read as unknown as typeof reads.People).Implementation.use((implementation) =>
      implementation.run(
        Record.map(params, (value) => swap(uuids, value)) as never,
        // `verifyReads` narrows the query with the raw parameters, so the ids
        // in its filter tree are mapped too, keeping params and query consistent.
        { ...query, filter: swapExpr(query.filter) },
        options,
      ),
    ),
    (rows) =>
      Array.map(rows, (row) => {
        const fields = swapRelationships(String(row["type"]), row, fixtureIds);
        return { ...fields, id: swap(fixtureIds, row["id"]) };
      }),
  ),
);

describe("Reads", () => {
  it.each([
    ["every computed field in memory", undefined],
    ["the computed fields implemented in SQL", inSql],
  ] as const)(
    "passes effect-domain's read conformance suite, %s",
    // runInTestTransaction is promise-based (ManagedRuntime), so the callback
    // is async rather than an Effect.
    // @effect-diagnostics-next-line asyncFunction:off
    async (_, computed) => {
      const mismatches = await runInTestTransaction(
        runtime,
        Effect.gen(function* () {
          yield* seed;
          return yield* Transaction.atomically(verify).pipe(
            Effect.provide(implementations(computed)),
          );
        }),
      );
      expect(mismatches).toEqual([]);
    },
  );

  it(
    "reads a translatable field back through the repository in every locale",
    // runInTestTransaction is promise-based (ManagedRuntime), so the callback
    // is async rather than an Effect.
    // @effect-diagnostics-next-line asyncFunction:off
    async () => {
      await runInTestTransaction(
        runtime,
        Effect.gen(function* () {
          yield* seed;
          const id = uuids["n-1"] ?? "";
          const loaded = yield* Transaction.atomically(
            Notices.Repository.use((repository) => repository.load(id)),
          );
          const original = Array.findFirst(instances, (each) => each.id === "n-1");
          expect(Option.map(loaded, ({ state }) => state)).toEqual(
            Option.map(original, ({ instance }) => instance),
          );
        }),
      );
    },
  );
});
