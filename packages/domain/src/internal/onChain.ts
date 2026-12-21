/** How a repository runs chain operations: on the open transaction, with failures mapped to the kernel's. */
import { StoredStateInvalid, type TransientFailure } from "@thomasfosterau/effect-domain/Errors";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { currentTransaction, fromDriverError } from "../Transaction.ts";
import { type ChainConflict, fromWriteError } from "./failures.ts";

const isStoredStateInvalid = Schema.is(StoredStateInvalid);

/**
 * Runners for `aggregate`'s chain operations on `CurrentTransaction`: `read`
 * maps a driver failure and passes `StoredStateInvalid` through, `write`
 * also maps a conflict or named constraint, and returns the version written.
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
      provide(operation).pipe(
        Effect.catch((error): Effect.Effect<never, StoredStateInvalid | TransientFailure> =>
          isStoredStateInvalid(error) ? Effect.fail(error) : fromDriverError(error),
        ),
      ),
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
