/**
 * The kernel's `Transaction` port over effect-drizzle-ext's `transact`: one
 * PostgreSQL transaction per `atomically`, and a SAVEPOINT for a nested one.
 *
 * @module Transaction
 */
import { isRetryableTransactionFailure } from "@thomasfosterau/effect-drizzle-ext/Errors";
import { TransientFailure } from "@thomasfosterau/effect-domain/Errors";
import { InTransaction, Transaction } from "@thomasfosterau/effect-domain/Transaction";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isSqlError, type SqlError } from "effect/sql/SqlError";

/**
 * The part of `makePgDatabase`'s services this module uses: `transact`, which
 * opens a transaction (or a SAVEPOINT inside one) and provides its
 * `CurrentTransaction`.
 */
export interface Transactional<Key extends string> {
  /** The database client's key, which the layer requires. */
  readonly Database: Context.Key<Key, unknown>;
  readonly transact: <A, E, R>(
    body: Effect.Effect<A, E, R>,
  ) => Effect.Effect<
    A,
    E | SqlError,
    Exclude<R, `${NoInfer<Key>}/CurrentTransaction`> | NoInfer<Key>
  >;
}

/**
 * The defect a repository or the outbox dies with when it runs without an open
 * `CurrentTransaction`: a port called outside `Transaction.atomically`, or
 * with this backend's `InTransaction` provided by hand.
 */
export class NoOpenTransaction extends Schema.TaggedError<
  NoOpenTransaction,
  { readonly brand: unique symbol }
>()("NoOpenTransaction", { port: Schema.String }) {}

/**
 * The open `CurrentTransaction`, or the {@link NoOpenTransaction} defect.
 */
export const currentTransaction = <I, S>(
  CurrentTransaction: Context.Key<I, S>,
  port: string,
): Effect.Effect<S, never, InTransaction> =>
  Effect.andThen(
    InTransaction,
    Effect.flatMap(Effect.serviceOption(CurrentTransaction), (open) =>
      Option.match(open, {
        onNone: () => Effect.die(new NoOpenTransaction({ port })),
        onSome: Effect.succeed,
      }),
    ),
  );

/**
 * The marker this backend provides inside a transaction.
 */
export const backend = "postgres";

/**
 * A driver failure as the kernel sees it: `TransientFailure` when a retry of
 * the whole transaction may succeed (a dropped connection, a serialization
 * failure, a deadlock), otherwise a defect. The repositories and the outbox
 * map their query failures through it too.
 */
export const fromDriverError = (cause: unknown): Effect.Effect<never, TransientFailure> =>
  (isSqlError(cause) && cause.isRetryable) || isRetryableTransactionFailure(cause)
    ? Effect.fail(new TransientFailure({ message: String(cause), cause }))
    : Effect.die(cause);

/**
 * `Transaction` over `database.transact`. The layer captures the `Database`
 * client when it is built, so `atomically` requires nothing more; inside the
 * work, `InTransaction` and the database's `CurrentTransaction` are both
 * provided, and a failure (or a defect) rolls back everything since the
 * matching `atomically` began (`TX-001`).
 *
 * @example
 * ```ts skip-type-checking
 * import { makePgDatabase } from "@thomasfosterau/effect-drizzle-ext-pg/PgDatabase";
 * import { Transaction } from "@thomasfosterau/effect-drizzle-ext-domain";
 *
 * const database = makePgDatabase({ relations, key: "Database" });
 * const TransactionLive = Transaction.layer(database); // needs database.layer
 * ```
 */
export const layer = <const Key extends string>(
  database: Transactional<Key>,
): Layer.Layer<Transaction, never, Key> =>
  Layer.effect(
    Transaction,
    Effect.gen(function* () {
      const context = yield* Effect.context<Key>();

      return Transaction.of({
        atomically: (work) =>
          database
            .transact(Effect.provideService(work, InTransaction, { backend }))
            .pipe(Effect.catchIf(isSqlError, fromDriverError), Effect.provideContext(context)),
      });
    }),
  );
