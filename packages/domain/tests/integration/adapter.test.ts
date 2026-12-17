/**
 * The three ports together against PostgreSQL, through the kernel's
 * `Aggregate.execute`: an instance on a version-chain leaf, its events in the
 * outbox table, all-or-nothing transactions with SAVEPOINT nesting, and a
 * concurrent writer at one head ending in `VersionConflict`.
 *
 * @module packages/domain/tests/integration/adapter
 */

import { makePgDatabase } from "@thomasfosterau/effect-drizzle-ext-pg/PgDatabase";
import { makeVersionChain } from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import { makeOutbox } from "@thomasfosterau/effect-drizzle-ext-pg/Outbox";
import {
  makeTestTransaction,
  testDatabaseLayer,
} from "@thomasfosterau/effect-drizzle-ext-pg/Testing";
import { Aggregate, Decision, Transaction } from "@thomasfosterau/effect-domain";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as PgClient from "@effect/sql-pg/PgClient";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { layer } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  ChainRepository,
  Outbox,
  Transaction as PgTransaction,
} from "@thomasfosterau/effect-drizzle-ext-domain";
import { counterTables, counterTree, node, outbox } from "../fixtures/schema.ts";

// ── The aggregate ─────────────────────────────────────────────────────────

const CounterId = Schema.String.pipe(Schema.brand("CounterId"));
type CounterId = typeof CounterId.Type;

class Opened extends Schema.TaggedClass<Opened, { readonly brand: unique symbol }>()("Opened", {
  title: Schema.String,
}) {}
class Incremented extends Schema.TaggedClass<Incremented, { readonly brand: unique symbol }>()(
  "Incremented",
  { by: Schema.Int },
) {}
class Open extends Schema.TaggedClass<Open, { readonly brand: unique symbol }>()("Open", {
  title: Schema.String,
}) {}
class Increment extends Schema.TaggedClass<Increment, { readonly brand: unique symbol }>()(
  "Increment",
  { by: Schema.Int },
) {}
class TooBig extends Schema.TaggedError<TooBig, { readonly brand: unique symbol }>()("TooBig", {
  limit: Schema.Int,
}) {}

class Negative extends Schema.TaggedError<Negative, { readonly brand: unique symbol }>()(
  "Negative",
  { count: Schema.Int },
) {}

const LIMIT = 10;

const Counter = Aggregate.make("Counter", {
  id: CounterId,
  state: Schema.Struct({ title: Schema.String, count: Schema.Int }),
  events: [Opened, Incremented],
})
  .creates(Open, ({ title }) =>
    Effect.succeed(Decision.accept({ title, count: 0 }, [new Opened({ title })])),
  )
  .handles(Increment, (state, { by }) =>
    state.count + by > LIMIT
      ? Effect.fail(new TooBig({ limit: LIMIT }))
      : Effect.succeed(
          Decision.accept({ ...state, count: state.count + by }, [new Incremented({ by })]),
        ),
  )
  // The fixture's CHECK, not the handler, keeps the count from going below zero.
  .onConstraint(
    "counter_version_count_nonnegative",
    (_violation, { state }) => new Negative({ count: state.count }),
  );

// ── The backend ───────────────────────────────────────────────────────────

const database = makePgDatabase({ relations: {}, key: "Database" });
const { CurrentTransaction } = database;

const url = Effect.orDie(Config.Redacted("DATABASE_URL_TEST"));
const databaseLayer = Layer.unwrap(
  Effect.map(url, (value) => testDatabaseLayer(database, { url: value })),
);

const decodeState = Schema.decodeUnknownSync(Counter.state);

const chain = makeVersionChain({ tree: counterTree, tables: counterTables, CurrentTransaction });

const appender = makeOutbox({ table: outbox, CurrentTransaction });

const ports = Layer.mergeAll(
  PgTransaction.layer(database),
  ChainRepository.layer(Counter, {
    chain: chain.counter,
    CurrentTransaction,
    fromRow: ({ state }) => decodeState(state),
    toRow: (state) => state,
    actor: "tester",
  }),
  Outbox.layer({ outbox: appender, CurrentTransaction }),
);

/** One pool and the ports for a block's specs; a live database runs on the live clock. */
const integration = layer(Layer.provideMerge(ports, databaseLayer), { excludeTestServices: true });
const { inTestTransaction } = makeTestTransaction(database);

const ID = CounterId.make("00000000-0000-4000-8000-0000000000c1");

/** No other backend waited on a lock within {@link awaitLockWaiter}'s deadline. */
class NoLockWaiter extends Schema.TaggedError<NoLockWaiter>()("NoLockWaiter", {
  message: Schema.String,
}) {}

/**
 * Resolves once another backend on the database waits on a lock, polling from
 * a connection of its own, so a race spec knows its second writer is blocked
 * rather than giving it a fixed time to get there.
 */
const awaitLockWaiter = Effect.gen(function* () {
  const client = yield* SqlClient.SqlClient;
  const waiting = client<{ readonly n: number }>`
    SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`.pipe(
    Effect.flatMap((rows) =>
      (rows[0]?.n ?? 0) > 0
        ? Effect.void
        : Effect.fail(new NoLockWaiter({ message: "no backend is waiting on a lock" })),
    ),
  );
  yield* Effect.retry(waiting, {
    while: Schema.is(NoLockWaiter),
    schedule: Schedule.spaced("5 millis"),
    times: 2_000,
  });
}).pipe(
  Effect.provide(
    Layer.unwrap(Effect.map(url, (value) => PgClient.layer({ url: value, maxConnections: 1 }))),
  ),
);

const execute = (command: Open | Increment, id: CounterId = ID) =>
  Transaction.atomically(Aggregate.execute(Counter, id, command));

const load = (id: CounterId = ID) =>
  Transaction.atomically(Counter.Repository.use((repo) => repo.load(id)));

const readOutbox = Effect.fn("readOutbox")(function* () {
  const tx = yield* CurrentTransaction;
  return yield* tx
    .select({
      stream: outbox.stream,
      version: outbox.streamVersion,
      index: outbox.eventIndex,
      type: outbox.type,
      payload: outbox.payload,
    })
    .from(outbox)
    .orderBy(asc(outbox.seq));
});

const save = (expected: Option.Option<bigint>) =>
  Transaction.atomically(
    Counter.Repository.use((repo) =>
      repo.save({ id: ID, expected, state: { title: "Visitors", count: 1 } }),
    ),
  );
const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(effect), (exit) =>
    Option.map(Exit.findErrorOption(exit), (error) => error._tag),
  );

integration((it) => {
  describe("execute", () => {
    it.effect("creates the node at version 0 and appends its events to the outbox", () =>
      inTestTransaction(
        Effect.gen(function* () {
          const executed = yield* execute(new Open({ title: "Visitors" }));
          expect(executed.version).toBe(0n);
          expect(yield* load()).toEqual(
            Option.some({ state: { title: "Visitors", count: 0 }, version: 0n }),
          );
          expect(yield* readOutbox()).toEqual([
            {
              stream: `Counter:${ID}`,
              version: 0n,
              index: 0,
              type: "Opened",
              payload: { _tag: "Opened", title: "Visitors" },
            },
          ]);
        }),
      ),
    );

    it.effect("appends the next version on each accepted command", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* execute(new Open({ title: "Visitors" }));
          yield* execute(new Increment({ by: 2 }));
          const executed = yield* execute(new Increment({ by: 3 }));
          expect(executed.version).toBe(2n);
          expect(yield* load()).toEqual(
            Option.some({ state: { title: "Visitors", count: 5 }, version: 2n }),
          );
          expect((yield* readOutbox()).map((row) => [row.version, row.type])).toEqual([
            [0n, "Opened"],
            [1n, "Incremented"],
            [2n, "Incremented"],
          ]);
        }),
      ),
    );

    it.effect("writes nothing for a rejection", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* execute(new Open({ title: "Visitors" }));
          const exit = yield* Effect.exit(execute(new Increment({ by: LIMIT + 1 })));
          expect(Exit.findErrorOption(exit)).toEqual(Option.some(new TooBig({ limit: LIMIT })));
          expect(Option.map(yield* load(), (loaded) => loaded.version)).toEqual(Option.some(0n));
          expect(yield* readOutbox()).toHaveLength(1);
        }),
      ),
    );

    it.effect(
      "fails with the rejection the aggregate declares for a broken constraint (AGG-003)",
      () =>
        inTestTransaction(
          Effect.gen(function* () {
            yield* execute(new Open({ title: "Visitors" }));
            const exit = yield* Effect.exit(execute(new Increment({ by: -1 })));
            expect(Exit.findErrorOption(exit)).toEqual(Option.some(new Negative({ count: -1 })));
            expect(Option.map(yield* load(), (loaded) => loaded.version)).toEqual(Option.some(0n));
            expect(yield* readOutbox()).toHaveLength(1);
          }),
        ),
    );

    it.effect(
      "rolls a nested atomically back to its SAVEPOINT and keeps the outer work (TX-001)",
      () =>
        inTestTransaction(
          Effect.gen(function* () {
            const outcome = yield* Transaction.atomically(
              Effect.gen(function* () {
                yield* Aggregate.execute(Counter, ID, new Open({ title: "Visitors" }));
                return yield* Effect.exit(
                  Transaction.atomically(
                    Effect.andThen(
                      Aggregate.execute(Counter, ID, new Increment({ by: 1 })),
                      Effect.fail("abandoned" as const),
                    ),
                  ),
                );
              }),
            );
            expect(Exit.isFailure(outcome)).toBe(true);
            expect(yield* load()).toEqual(
              Option.some({ state: { title: "Visitors", count: 0 }, version: 0n }),
            );
            expect(yield* readOutbox()).toHaveLength(1);
          }),
        ),
    );

    it.effect("commits or rolls back a saga across instances as one transaction (TX-001)", () =>
      Effect.gen(function* () {
        const OTHER = CounterId.make("00000000-0000-4000-8000-0000000000c3");
        // Moves `by` from one counter to another: two commands, one transaction.
        const transfer = (by: number) =>
          Transaction.atomically(
            Effect.andThen(
              Aggregate.execute(Counter, ID, new Increment({ by: -by })),
              Aggregate.execute(Counter, OTHER, new Increment({ by })),
            ),
          );
        const counts = Effect.all([load(), load(OTHER)], { concurrency: 1 }).pipe(
          Effect.map(Arr.map(Option.map(({ state }) => state.count))),
        );
        yield* inTestTransaction(
          Effect.gen(function* () {
            yield* execute(new Open({ title: "From" }));
            yield* execute(new Open({ title: "To" }), OTHER);
            yield* execute(new Increment({ by: 10 }));
            yield* execute(new Increment({ by: 8 }), OTHER);
            yield* transfer(2);
            expect(yield* counts).toEqual([Option.some(8), Option.some(10)]);
            // The second step overflows, so the first one's decrement rolls back with it.
            const exit = yield* Effect.exit(transfer(1));
            expect(Exit.findErrorOption(exit)).toEqual(Option.some(new TooBig({ limit: LIMIT })));
            expect(yield* counts).toEqual([Option.some(8), Option.some(10)]);
            expect(yield* readOutbox()).toHaveLength(6);
          }),
        );
      }),
    );

    it.effect("fails AggregateNotFound for an update to an unknown instance", () =>
      inTestTransaction(
        Effect.gen(function* () {
          const exit = yield* Effect.exit(execute(new Increment({ by: 1 })));
          expect(Option.map(Exit.findErrorOption(exit), (error) => error._tag)).toEqual(
            Option.some("AggregateNotFound"),
          );
        }),
      ),
    );
  });

  describe("the repository", () => {
    it.effect(
      "fails VersionConflict for a create over a taken id and for a stale expected version",
      () =>
        inTestTransaction(
          Effect.gen(function* () {
            expect(yield* save(Option.none())).toBe(0n);
            expect(yield* tagOf(save(Option.none()))).toEqual(Option.some("VersionConflict"));
            expect(yield* save(Option.some(0n))).toBe(1n);
            expect(yield* tagOf(save(Option.some(0n)))).toEqual(Option.some("VersionConflict"));
          }),
        ),
    );

    it.effect("loads a tombstoned node as absent", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* save(Option.none());
          yield* chain.counter.delete(ID, { actor: undefined });
          expect(yield* load()).toEqual(Option.none());
        }),
      ),
    );
  });

  describe("the concurrent-writer race", () => {
    const RACED = CounterId.make("00000000-0000-4000-8000-0000000000c2");

    it.effect(
      "ends in exactly one VersionConflict when two commands decide on one head (AGG-001)",
      () =>
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.orDie(
              database.transact(
                Effect.gen(function* () {
                  const tx = yield* CurrentTransaction;
                  yield* tx.delete(outbox).where(eq(outbox.stream, `Counter:${RACED}`));
                  yield* tx.delete(node).where(inArray(node.id, [RACED]));
                }),
              ),
            ),
          );
          // The block's pool and a second one: two connections, real transactions that commit.
          const second = yield* Layer.buildWithMemoMap(
            Layer.provideMerge(ports, databaseLayer),
            yield* Layer.makeMemoMap,
            yield* Effect.scope,
          );
          yield* execute(new Open({ title: "Race" }), RACED);
          // The first transaction appends version 1 and stays open; the second
          // loads the same head (0), decides, and blocks on the chain's
          // `(id, version)` key until the first commits, then loses it.
          const wrote = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const winner = yield* Effect.forkChild(
            Transaction.atomically(
              Effect.gen(function* () {
                const executed = yield* Aggregate.execute(Counter, RACED, new Increment({ by: 1 }));
                yield* Deferred.succeed(wrote, undefined);
                yield* Deferred.await(release);
                return executed.version;
              }),
            ),
          );
          yield* Deferred.await(wrote);
          const loser = yield* Effect.forkChild(
            execute(new Increment({ by: 2 }), RACED).pipe(
              Effect.exit,
              Effect.provideContext(second),
            ),
          );
          // Commit the first only once the second is blocked on its append.
          yield* awaitLockWaiter;
          yield* Deferred.succeed(release, undefined);
          expect(yield* Fiber.join(winner)).toBe(1n);
          const lost = yield* Fiber.join(loser);
          expect(Option.map(Exit.findErrorOption(lost), (error) => error._tag)).toEqual(
            Option.some("VersionConflict"),
          );
          expect(yield* load(RACED)).toEqual(
            Option.some({ state: { title: "Race", count: 1 }, version: 1n }),
          );
          const events = yield* database.transact(
            Effect.gen(function* () {
              const tx = yield* CurrentTransaction;
              return yield* tx.execute<{ readonly n: string }>(
                sql`SELECT count(*) AS n FROM ${outbox} WHERE ${outbox.stream} = ${`Counter:${RACED}`}`,
              );
            }),
          );
          expect(Number(events.rows[0]?.n)).toBe(2);
        }),
    );
  });
});
