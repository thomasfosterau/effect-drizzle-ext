/**
 * `./VersionedRow` against PostgreSQL, over a plain table with a
 * `versionColumn`: insert at version 0 and never upsert, each write bumps the
 * version under its precondition, and two transactions racing from one read
 * end in one write and one `StaleVersion`.
 *
 * @module packages/pg/tests/integration/versioned-row
 */

import { sql } from "drizzle-orm";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import { describe, expect } from "vite-plus/test";
import { makePgDatabase } from "../../src/PgDatabase.ts";
import { makeTestTransaction } from "../../src/Testing.ts";
import { makeVersionedRow, versionColumn } from "../../src/VersionedRow.ts";
import { awaitLockWaiter, integrationLayerWith, separateDatabase } from "./database-url.ts";

const database = makePgDatabase({ relations: {}, key: "Database" });
const { CurrentTransaction, transact } = database;
const { inTestTransaction, attemptInSavepoint } = makeTestTransaction(database);

const account = pgTable("versioned_row_spec", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").unique(),
  ...versionColumn(),
});
const accounts = makeVersionedRow({ table: account, CurrentTransaction, type: "account" });

const firstText = "00000000-0000-4000-8000-0000000000c1";
const secondText = "00000000-0000-4000-8000-0000000000c2";

const exec = Effect.fn("versionedRow.exec")(function* (statement: ReturnType<typeof sql>) {
  yield* transact(Effect.flatMap(CurrentTransaction, (tx) => tx.execute(statement)));
});

/** The spec's table, committed for the block and dropped after it. */
const specTable = Layer.effectDiscard(
  Effect.acquireRelease(
    exec(sql`
      CREATE TABLE IF NOT EXISTS versioned_row_spec (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        email text CONSTRAINT versioned_row_spec_email_unique UNIQUE,
        version bigint NOT NULL DEFAULT 0
      )`),
    () => Effect.orDie(exec(sql`DROP TABLE IF EXISTS versioned_row_spec`)),
  ),
);

/** The tag of an effect's typed failure, if it failed with one. */
const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(effect), (exit) =>
    Option.map(Exit.findErrorOption(exit), (error) => error._tag),
  );

integrationLayerWith(
  database,
  specTable,
)((it) => {
  describe("makeVersionedRow", () => {
    it.effect("inserts at version 0, bumps on each write, and loads row and version together", () =>
      inTestTransaction(
        Effect.gen(function* () {
          expect(yield* accounts.insert(firstText, { name: "Ada" })).toEqual({
            id: firstText,
            version: 0n,
          });
          expect(
            yield* accounts.update({
              id: firstText,
              patch: { name: "Ada L." },
              expectedVersion: 0n,
            }),
          ).toEqual({ id: firstText, version: 1n });
          expect(yield* accounts.update({ id: firstText, patch: {} })).toEqual({
            id: firstText,
            version: 2n,
          });
          expect(yield* accounts.load(firstText)).toEqual(
            Option.some({ id: firstText, name: "Ada L.", email: null, version: 2n }),
          );
          expect(yield* accounts.load(secondText)).toEqual(Option.none());
        }),
      ),
    );

    it.effect("never upserts, and reports another unique key as a UniqueViolation", () =>
      Effect.gen(function* () {
        yield* inTestTransaction(
          Effect.gen(function* () {
            yield* accounts.insert(firstText, { name: "Ada", email: "ada@example.com" });
            // A refused insert aborts the transaction, so each runs in a savepoint.
            const taken = yield* attemptInSavepoint(accounts.insert(firstText, { name: "Other" }));
            expect(Option.map(Exit.findErrorOption(taken), (entry) => entry._tag)).toEqual(
              Option.some("NodeAlreadyExists"),
            );
          }),
        );
        yield* inTestTransaction(
          Effect.gen(function* () {
            yield* accounts.insert(firstText, { name: "Ada", email: "ada@example.com" });
            const duplicate = yield* attemptInSavepoint(
              accounts.insert(secondText, { name: "Bea", email: "ada@example.com" }),
            );
            expect(Option.map(Exit.findErrorOption(duplicate), (entry) => entry._tag)).toEqual(
              Option.some("UniqueViolation"),
            );
          }),
        );
      }),
    );

    it.effect("writes nothing under a stale precondition, and reports an unknown id", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* accounts.insert(firstText, { name: "Ada" });
          yield* accounts.update({ id: firstText, patch: { name: "Ada L." } });
          const stale = yield* Effect.exit(
            accounts.update({ id: firstText, patch: { name: "Lost" }, expectedVersion: 0n }),
          );
          expect(Exit.findErrorOption(stale)).toEqual(
            Option.some(
              expect.objectContaining({ _tag: "StaleVersion", expected: 0n, current: 1n }),
            ),
          );
          expect(yield* tagOf(accounts.delete(firstText, { expectedVersion: 0n }))).toEqual(
            Option.some("StaleVersion"),
          );
          expect(Option.map(yield* accounts.load(firstText), (row) => row.name)).toEqual(
            Option.some("Ada L."),
          );
          expect(yield* tagOf(accounts.update({ id: secondText, patch: {} }))).toEqual(
            Option.some("NodeNotFound"),
          );
          expect(
            yield* tagOf(accounts.update({ id: secondText, patch: {}, expectedVersion: 0n })),
          ).toEqual(Option.some("NodeNotFound"));
          expect(yield* accounts.delete(firstText, { expectedVersion: 1n })).toEqual({
            id: firstText,
            version: 1n,
          });
          expect(yield* accounts.load(firstText)).toEqual(Option.none());
          expect(yield* tagOf(accounts.delete(firstText))).toEqual(Option.some("NodeNotFound"));
        }),
      ),
    );

    describe("two transactions writing from the same read", () => {
      it.effect("let the first write and fail the second StaleVersion", () =>
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.orDie(exec(sql`DELETE FROM versioned_row_spec WHERE id = ${firstText}`)),
          );
          // The block's pool and a second one: two connections, real transactions that commit.
          const second = yield* separateDatabase(database);
          yield* transact(accounts.insert(firstText, { name: "Ada" }));
          // The first holds the row lock until released; the second blocks on it,
          // then re-checks the version the first moved.
          const locked = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const held = yield* Effect.forkChild(
            transact(
              Effect.gen(function* () {
                yield* accounts.update({
                  id: firstText,
                  patch: { name: "First" },
                  expectedVersion: 0n,
                });
                yield* Deferred.succeed(locked, undefined);
                yield* Deferred.await(release);
              }),
            ),
          );
          yield* Deferred.await(locked);
          const racing = yield* Effect.forkChild(
            transact(
              tagOf(
                accounts.update({ id: firstText, patch: { name: "Second" }, expectedVersion: 0n }),
              ),
            ).pipe(Effect.provideContext(second)),
          );
          yield* awaitLockWaiter;
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(held);
          expect(yield* Fiber.join(racing)).toEqual(Option.some("StaleVersion"));
          const loaded = yield* transact(accounts.load(firstText)).pipe(
            Effect.provideContext(second),
          );
          expect(Option.map(loaded, (row) => [row.name, row.version])).toEqual(
            Option.some(["First", 1n]),
          );
        }),
      );
    });
  });
});
