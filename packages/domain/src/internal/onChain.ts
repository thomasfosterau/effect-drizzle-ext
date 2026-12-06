/** How a repository runs chain operations: on the open transaction, with failures mapped to the kernel's. */
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { currentTransaction, fromDriverError } from "../Transaction.ts";
import { type ChainConflict, fromWriteError } from "./failures.ts";

/**
 * Runners for `aggregate`'s chain operations on `CurrentTransaction`: `read`
 * maps a driver failure, `write` also a conflict or named constraint, and
 * returns the version written.
 */
export const onChain = <I>(CurrentTransaction: Context.Key<I, unknown>, aggregate: string) => {
  const provide = <A, E>(operation: Effect.Effect<A, E, I>) =>
    Effect.provideServiceEffect(
      operation,
      CurrentTransaction,
      currentTransaction(CurrentTransaction, `${aggregate} repository`),
    );
  return {
    read: <A, E>(operation: Effect.Effect<A, E, I>) =>
      provide(operation).pipe(Effect.catch(fromDriverError)),
    write: <E>(
      id: string,
      operation: Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>,
    ) =>
      provide(operation).pipe(
        Effect.map(({ version }) => version),
        Effect.catch((error) => fromWriteError(aggregate, id, error)),
      ),
  };
};
