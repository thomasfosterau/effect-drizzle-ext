/**
 * The adapter's mappings without a database: a fake `transact` and an
 * in-memory leaf chain stand in for effect-drizzle-ext-pg, so each driver and
 * chain failure can be raised on demand. The integration suite runs the same
 * ports against PostgreSQL.
 *
 * @module packages/domain/tests/ports
 */

import { it } from "@effect/vitest";
import {
  NodeAlreadyExists,
  NodeNotFound,
  StaleVersion,
  VersionConflict as ChainVersionConflict,
  type LeafChain,
} from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import {
  CheckViolation,
  ForeignKeyViolation,
  NotNullViolation,
  UniqueViolation,
} from "@thomasfosterau/effect-drizzle-ext/Errors";
import { Aggregate, Decision, Transaction } from "@thomasfosterau/effect-domain";
import { Outbox as OutboxPort } from "@thomasfosterau/effect-domain/Outbox";
import type * as PgOutbox from "@thomasfosterau/effect-drizzle-ext-pg/Outbox";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { ConnectionError, SqlError, SqlSyntaxError } from "effect/sql/SqlError";
import { describe, expect } from "vite-plus/test";
import {
  ChainRepository,
  Outbox,
  Transaction as PgTransaction,
} from "@thomasfosterau/effect-drizzle-ext-domain";
import { change } from "./fixtures/change.ts";

// ── Fakes ─────────────────────────────────────────────────────────────────

const Database = Context.Service<"Fake", { readonly name: string }>("Fake");
const CurrentTransaction = Context.Service<"Fake/CurrentTransaction", { readonly depth: number }>(
  "Fake/CurrentTransaction",
);

/** `transact` that provides a transaction marker and fails with `failure` when given one. */
const fakeDatabase = (
  failure: Option.Option<SqlError> = Option.none(),
): PgTransaction.Transactional<"Fake"> => ({
  Database,
  transact: <A, E, R>(
    body: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | SqlError, Exclude<R, "Fake/CurrentTransaction"> | "Fake"> =>
    Effect.andThen(
      Database,
      Option.match(failure, {
        onNone: (): Effect.Effect<A, E | SqlError, Exclude<R, "Fake/CurrentTransaction">> =>
          Effect.provideService(body, CurrentTransaction, { depth: 1 }),
        onSome: (error) => Effect.fail(error),
      }),
    ),
});

const sqlError = (retryable: boolean) =>
  new SqlError({
    reason: retryable
      ? new ConnectionError({ cause: "connection reset" })
      : new SqlSyntaxError({ cause: "syntax error" }),
  });

interface Row {
  readonly title: string;
  readonly count: number;
}

type Action = "create" | "update" | "delete";

type Failure =
  | NodeAlreadyExists
  | NodeNotFound
  | StaleVersion
  | ChainVersionConflict
  | SqlError
  | UniqueViolation
  | ForeignKeyViolation
  | NotNullViolation
  | CheckViolation;

type Versions = ReadonlyArray<{ readonly action: Action; readonly state: Row }>;

const EMPTY: Row = { title: "", count: 0 };
const EPOCH = DateTime.makeUnsafe(0);

const headOf = (versions: Versions) => ({
  version: BigInt(versions.length - 1),
  action: Option.getOrElse(
    Option.map(Array.last(versions), (last) => last.action),
    () => "create" as const,
  ),
  timestamp: EPOCH,
});

const append =
  (id: string, version: { readonly action: Action; readonly state: Row }) =>
  (rows: HashMap.HashMap<string, Versions>) =>
    HashMap.set(rows, id, [...Option.getOrElse(HashMap.get(rows, id), () => []), version]);

const stateAt = (versions: Versions, index: number): Row =>
  Option.getOrElse(
    Option.map(Array.get(versions, index), (entry) => entry.state),
    () => EMPTY,
  );

const unused = () => Effect.die("unused");

/** A leaf chain over one map, with a failure to inject into the next write. */
const makeFakeChain = Effect.fnUntraced(function* () {
  const rows = yield* Ref.make(HashMap.empty<string, Versions>());
  const fail = yield* Ref.make(Option.none<Failure>());
  const failRead = yield* Ref.make(Option.none<Failure>());

  const takeFrom = (ref: Ref.Ref<Option.Option<Failure>>) =>
    Effect.flatMap(Ref.getAndSet(ref, Option.none()), (failure) =>
      Option.match(failure, { onNone: () => Effect.void, onSome: Effect.fail }),
    );
  const injected = takeFrom(fail);
  const versionsOf = (id: string) =>
    Effect.map(Ref.get(rows), (map) => Option.getOrElse(HashMap.get(map, id), (): Versions => []));
  const chain: LeafChain<
    Row,
    Row,
    Partial<Row>,
    never,
    never,
    Failure,
    "Fake/CurrentTransaction"
  > = {
    head: (id) =>
      Effect.andThen(
        CurrentTransaction,
        Effect.map(Ref.get(rows), (map) => Option.map(HashMap.get(map, id), headOf)),
      ),
    getVersion: (id, version) =>
      Effect.map(Effect.andThen(takeFrom(failRead), versionsOf(id)), (versions) => ({
        ...headOf(versions),
        version,
        state: stateAt(versions, Number(version)),
        keyed: {},
      })),
    create: ({ id = "", state }) =>
      Effect.andThen(
        injected,
        Effect.as(Ref.update(rows, append(id, { action: "create", state })), { id, version: 0n }),
      ),
    update: ({ id, patch }) =>
      Effect.andThen(
        injected,
        Effect.flatMap(versionsOf(id), (versions) =>
          Effect.as(
            Ref.update(
              rows,
              append(id, {
                action: "update",
                state: { ...stateAt(versions, versions.length - 1), ...patch },
              }),
            ),
            { id, version: BigInt(versions.length) },
          ),
        ),
      ),
    restore: unused,
    delete: (id) =>
      Effect.as(Ref.update(rows, append(id, { action: "delete", state: EMPTY })), {
        id,
        version: 0n,
        alreadyDeleted: false,
      }),
    restoreVersion: unused,
    history: unused,
    refine: unused,
    load: unused,
    setPointer: unused,
  };
  return {
    chain,
    fail: (failure: Failure) => Ref.set(fail, Option.some(failure)),
    failRead: (failure: Failure) => Ref.set(failRead, Option.some(failure)),
  };
});

// ── The aggregate ─────────────────────────────────────────────────────────

const CounterId = Schema.String.pipe(Schema.brand("CounterId"));

class Opened extends Schema.TaggedClass<Opened, { readonly brand: unique symbol }>()("Opened", {
  title: Schema.String,
}) {}
class Open extends Schema.TaggedClass<Open, { readonly brand: unique symbol }>()("Open", {
  title: Schema.String,
}) {}
class TitleTaken extends Schema.TaggedError<TitleTaken, { readonly brand: unique symbol }>()(
  "TitleTaken",
  { title: Schema.String },
) {}
class Bump extends Schema.TaggedClass<Bump, { readonly brand: unique symbol }>()("Bump", {}) {}

const Counter = Aggregate.make("Counter", {
  id: CounterId,
  state: Schema.Struct({ title: Schema.String, count: Schema.Int }),
  events: [Opened],
})
  .creates(Open, ({ title }) =>
    Effect.succeed(Decision.accept({ title, count: 0 }, [new Opened({ title })])),
  )
  .handles(Bump, (state) => Effect.succeed(Decision.accept({ ...state, count: state.count + 1 })))
  .onConstraint(
    "counter_title_key",
    (_violation, { state }) => new TitleTaken({ title: state.title }),
  );

const ID = CounterId.make("c-1");

const setup = (options: { readonly failure?: SqlError } = {}) =>
  Effect.gen(function* () {
    const { chain, fail, failRead } = yield* makeFakeChain();
    const appended = yield* Ref.make<ReadonlyArray<PgOutbox.OutboxEvent>>([]);
    const appendFailure = yield* Ref.make(Option.none<SqlError>());
    const outbox: Outbox.Appender<SqlError, "Fake/CurrentTransaction"> = {
      append: (rows) =>
        Effect.andThen(
          Effect.flatMap(Ref.getAndSet(appendFailure, Option.none()), (failure) =>
            Option.match(failure, { onNone: () => Effect.void, onSome: Effect.fail }),
          ),
          Ref.update(appended, (all) => [...all, ...rows]),
        ),
    };
    const layer = Layer.mergeAll(
      PgTransaction.layer(fakeDatabase(Option.fromUndefinedOr(options.failure))),
      ChainRepository.layer(Counter, {
        chain,
        CurrentTransaction,
        fromRow: ({ state }) => state,
        toRow: (state) => state,
      }),
      Outbox.layer({ outbox, CurrentTransaction }),
    ).pipe(Layer.provide(Layer.succeed(Database, { name: "fake" })));
    const context = yield* Layer.build(layer);

    const run = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideContext(effect, context);
    return {
      run,
      chain,
      fail,
      failRead,
      failAppend: (failure: SqlError) => Ref.set(appendFailure, Option.some(failure)),
      appended: Ref.get(appended),
    };
  });

const execute = (command: Open | Bump) =>
  Transaction.atomically(Aggregate.execute(Counter, ID, command));

const tagOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(effect), (exit) =>
    Option.flatMap(Exit.findErrorOption(exit), (error) =>
      Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
        ? Option.some(error._tag)
        : Option.none(),
    ),
  );

// ── Tests ─────────────────────────────────────────────────────────────────

describe("Transaction.layer", () => {
  it.effect("maps a retryable SqlError to TransientFailure", () =>
    Effect.gen(function* () {
      const { run } = yield* setup({ failure: sqlError(true) });
      expect(yield* tagOf(run(execute(new Open({ title: "a" }))))).toEqual(
        Option.some("TransientFailure"),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("dies on a SqlError a retry won't fix", () =>
    Effect.gen(function* () {
      const { run } = yield* setup({ failure: sqlError(false) });
      const exit = yield* Effect.exit(run(execute(new Open({ title: "a" }))));
      expect(Exit.hasDies(exit)).toBe(true);
    }).pipe(Effect.scoped),
  );
});

describe("ChainRepository.layer", () => {
  it.effect(
    "creates at version 0, appends after, and records rows under the instance's stream",
    () =>
      Effect.gen(function* () {
        const { run, appended } = yield* setup();
        expect((yield* run(execute(new Open({ title: "a" })))).version).toBe(0n);
        expect((yield* run(execute(new Bump()))).state).toEqual({ title: "a", count: 1 });
        expect(yield* appended).toEqual([
          {
            stream: "Counter:c-1",
            streamVersion: 0n,
            eventIndex: 0,
            type: "Opened",
            payload: { _tag: "Opened", title: "a" },
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("maps each chain conflict to VersionConflict", () =>
    Effect.gen(function* () {
      const { run, fail } = yield* setup();
      yield* run(execute(new Open({ title: "a" })));
      const tags = yield* Effect.forEach(
        [
          new NodeNotFound({ type: "counter", id: "c-1" }),
          new StaleVersion({ type: "counter", id: "c-1", expected: 0n, current: 1n }),
          new ChainVersionConflict({ id: "c-1", version: 1n }),
        ],
        (failure) => Effect.andThen(fail(failure), tagOf(run(execute(new Bump())))),
        { concurrency: 1 },
      );
      expect(tags).toEqual(Array.replicate(Option.some("VersionConflict"), 3));
    }).pipe(Effect.scoped),
  );

  it.effect("maps a taken id on create to VersionConflict", () =>
    Effect.gen(function* () {
      const { run, fail } = yield* setup();
      yield* fail(new NodeAlreadyExists({ type: "counter", id: "c-1" }));
      expect(yield* tagOf(run(execute(new Open({ title: "a" }))))).toEqual(
        Option.some("VersionConflict"),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("fails StoredStateInvalid for a stored state the current schema doesn't decode", () =>
    Effect.gen(function* () {
      const { run, chain } = yield* setup();
      // Written before `count` became an integer.
      yield* run(
        Effect.provideService(
          chain.create({ id: ID, state: { title: "a", count: 1.5 }, actor: undefined }),
          CurrentTransaction,
          { depth: 1 },
        ),
      );
      const failure = yield* Effect.flip(run(execute(new Bump())));
      expect(failure).toMatchObject({
        _tag: "StoredStateInvalid",
        aggregate: "Counter",
        id: "c-1",
      });
      expect(Schema.isSchemaError(Predicate.hasProperty(failure, "cause") && failure.cause)).toBe(
        true,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reads an older stored shape through the aggregate's `stored` upgrade", () =>
    Effect.gen(function* () {
      const { chain } = yield* makeFakeChain();
      const State = Schema.Struct({ title: Schema.String, count: Schema.Int });
      const Upgraded = Aggregate.make("Counter", {
        id: CounterId,
        state: State,
        // Counts stored before they had to be integers restart at zero.
        stored: Schema.Union([
          State,
          Schema.Struct({ title: Schema.String, count: Schema.Finite }).pipe(
            Schema.decodeTo(
              State,
              SchemaTransformation.transform({
                decode: ({ title }) => ({ title, count: 0 }),
                encode: (state) => state,
              }),
            ),
          ),
        ]),
        events: [],
      });
      const context = yield* Layer.build(
        Layer.mergeAll(
          PgTransaction.layer(fakeDatabase()),
          ChainRepository.layer(Upgraded, {
            chain,
            CurrentTransaction,
            fromRow: ({ state }) => state,
            toRow: (state) => state,
          }),
        ).pipe(Layer.provide(Layer.succeed(Database, { name: "fake" }))),
      );
      yield* Effect.provideService(
        chain.create({ id: ID, state: { title: "a", count: 1.5 }, actor: undefined }),
        CurrentTransaction,
        { depth: 1 },
      );
      const loaded = yield* Transaction.atomically(
        Upgraded.Repository.use((repository) => repository.load(ID)),
      ).pipe(Effect.provideContext(context));
      expect(loaded).toEqual(Option.some({ state: { title: "a", count: 0 }, version: 0n }));
    }).pipe(Effect.scoped),
  );

  it.effect("maps a retryable failure reading the head's version to TransientFailure", () =>
    Effect.gen(function* () {
      const { run, failRead } = yield* setup();
      yield* run(execute(new Open({ title: "a" })));
      yield* failRead(sqlError(true));
      expect(yield* tagOf(run(execute(new Bump())))).toEqual(Option.some("TransientFailure"));
    }).pipe(Effect.scoped),
  );

  it.effect("maps a retryable driver failure to TransientFailure", () =>
    Effect.gen(function* () {
      const { run, fail } = yield* setup();
      yield* fail(sqlError(true));
      expect(yield* tagOf(run(execute(new Open({ title: "a" }))))).toEqual(
        Option.some("TransientFailure"),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("maps a declared constraint's violation to the aggregate's rejection", () =>
    Effect.gen(function* () {
      const { run, fail } = yield* setup();
      yield* fail(
        new UniqueViolation({
          constraint: Option.some("counter_title_key"),
          table: Option.some("counter_version"),
          detail: Option.some("Key (title)=(a) already exists."),
          cause: "23505",
        }),
      );
      const exit = yield* Effect.exit(run(execute(new Open({ title: "a" }))));
      expect(Exit.findErrorOption(exit)).toEqual(Option.some(new TitleTaken({ title: "a" })));
    }).pipe(Effect.scoped),
  );

  it.effect("maps a named foreign key or check violation to ConstraintViolated", () =>
    Effect.gen(function* () {
      const { run, fail } = yield* setup();
      const save = run(
        Transaction.atomically(
          Counter.Repository.use((repository) =>
            repository.save({
              id: ID,
              expected: Option.none(),
              state: { title: "a", count: 0 },
              change,
            }),
          ),
        ),
      );
      const violations = yield* Effect.forEach(
        [
          new ForeignKeyViolation({
            constraint: Option.some("counter_parent_fk"),
            table: Option.some("counter"),
            detail: Option.some("Key (parent)=(p) is not present."),
            cause: "23503",
          }),
          new CheckViolation({
            constraint: Option.some("counter_count_check"),
            table: Option.some("counter_version"),
            cause: "23514",
          }),
        ],
        (failure) => Effect.andThen(fail(failure), Effect.flip(save)),
        { concurrency: 1 },
      );
      expect(violations).toMatchObject([
        {
          _tag: "ConstraintViolated",
          aggregate: "Counter",
          id: "c-1",
          constraint: "counter_parent_fk",
          table: Option.some("counter"),
          detail: Option.some("Key (parent)=(p) is not present."),
        },
        {
          _tag: "ConstraintViolated",
          constraint: "counter_count_check",
          table: Option.some("counter_version"),
          detail: Option.none(),
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("dies on an undeclared, unnamed or NOT NULL violation", () =>
    Effect.gen(function* () {
      const { run, fail } = yield* setup();
      const exits = yield* Effect.forEach(
        [
          new UniqueViolation({
            constraint: Option.some("counter_other_key"),
            table: Option.none(),
            detail: Option.none(),
            cause: "23505",
          }),
          new CheckViolation({ constraint: Option.none(), table: Option.none(), cause: "23514" }),
          new NotNullViolation({
            column: Option.some("title"),
            table: Option.none(),
            cause: "23502",
          }),
        ],
        (failure) =>
          Effect.andThen(fail(failure), Effect.exit(run(execute(new Open({ title: "a" }))))),
        { concurrency: 1 },
      );
      expect(exits.map(Exit.hasDies)).toEqual([true, true, true]);
    }).pipe(Effect.scoped),
  );

  it.effect("loads a tombstone as absent", () =>
    Effect.gen(function* () {
      const { run, chain } = yield* setup();
      const load = run(
        Transaction.atomically(Counter.Repository.use((repository) => repository.load(ID))),
      );
      yield* run(execute(new Open({ title: "a" })));
      expect(Option.isSome(yield* load)).toBe(true);
      yield* Effect.provideService(chain.delete(ID, { actor: undefined }), CurrentTransaction, {
        depth: 1,
      });
      expect(yield* load).toEqual(Option.none());
    }).pipe(Effect.scoped),
  );

  it.effect("dies when no CurrentTransaction is open", () =>
    Effect.gen(function* () {
      const { run } = yield* setup();
      const exit = yield* Effect.exit(
        run(
          Counter.Repository.use((repository) => repository.load(ID)).pipe(
            Effect.provideService(Transaction.InTransaction, { backend: "postgres" }),
          ),
        ),
      );
      expect(Exit.hasDies(exit)).toBe(true);
    }).pipe(Effect.scoped),
  );
});

describe("Outbox.layer", () => {
  it.effect(
    "maps an append's retryable failure to TransientFailure, rolling the command back",
    () =>
      Effect.gen(function* () {
        const { run, failAppend } = yield* setup();
        yield* failAppend(sqlError(true));
        expect(yield* tagOf(run(execute(new Open({ title: "a" }))))).toEqual(
          Option.some("TransientFailure"),
        );
      }).pipe(Effect.scoped),
  );

  it.effect("dies when no CurrentTransaction is open", () =>
    Effect.gen(function* () {
      const { run } = yield* setup();
      const exit = yield* Effect.exit(
        run(
          OutboxPort.use((outbox) =>
            outbox.record({ aggregate: "Counter", id: "c-1", version: 0n, events: [] }),
          ).pipe(Effect.provideService(Transaction.InTransaction, { backend: "postgres" })),
        ),
      );
      expect(Exit.hasDies(exit)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("records nothing for an entry with no events", () =>
    Effect.sync(() => {
      expect(Outbox.rowsOf({ aggregate: "Counter", id: "c-1", version: 3n, events: [] })).toEqual(
        [],
      );
    }),
  );
});

describe("fromDriverError", () => {
  it.effect("classifies a driver error carrying SQLSTATE 40001 as transient", () =>
    Effect.gen(function* () {
      const failure = { code: "40001", message: "could not serialize access" };
      expect(yield* tagOf(PgTransaction.fromDriverError(failure))).toEqual(
        Option.some("TransientFailure"),
      );
    }),
  );
});
