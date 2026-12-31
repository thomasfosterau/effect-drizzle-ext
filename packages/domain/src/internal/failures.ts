/** How chain failures become the kernel's: a conflict, a named constraint, a driver failure, or stored state that no longer decodes. */
import { type ClassifiedError, classifyError } from "@thomasfosterau/effect-drizzle-ext/Errors";
import type * as Chain from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import {
  ConstraintViolated,
  StoredStateInvalid,
  type TransientFailure,
  VersionConflict,
} from "@thomasfosterau/effect-domain/Errors";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import { fromDriverError } from "../Transaction.ts";

/** The failures a chain write reports when another writer got there first, or the id is taken. */
export type ChainConflict =
  | Chain.NodeAlreadyExists
  | Chain.NodeNotFound
  | Chain.StaleVersion
  | Chain.VersionConflict;

/** Whether a chain write's failure is a {@link ChainConflict} rather than the driver's `E`. */
const isChainConflict = <E>(error: E | ChainConflict): error is ChainConflict =>
  Predicate.isTagged(error, "NodeAlreadyExists") ||
  Predicate.isTagged(error, "NodeNotFound") ||
  Predicate.isTagged(error, "StaleVersion") ||
  Predicate.isTagged(error, "VersionConflict");

/** What a classified violation says about the constraint it broke; a NOT NULL names none. */
interface ViolationFacts {
  readonly constraint: Option.Option<string>;
  readonly table: Option.Option<string>;
  readonly detail: Option.Option<string>;
}

const factsOf: (error: ClassifiedError) => Option.Option<ViolationFacts> =
  Match.type<ClassifiedError>().pipe(
    Match.tag("UniqueViolation", "ForeignKeyViolation", ({ constraint, table, detail }) =>
      Option.some({ constraint, table, detail }),
    ),
    Match.tag("CheckViolation", "ExclusionViolation", ({ constraint, table }) =>
      Option.some({ constraint, table, detail: Option.none() }),
    ),
    Match.orElse(() => Option.none()),
  );

/**
 * A write's failure for instance `id` of `aggregate`: a chain conflict is
 * `VersionConflict` (`AGG-001`), a named constraint violation
 * `ConstraintViolated` (`AGG-003`), and anything else whatever
 * `fromDriverError` makes of it.
 */
export const fromWriteError = <E>(
  aggregate: string,
  id: string,
  error: E | ChainConflict,
): Effect.Effect<never, VersionConflict | ConstraintViolated | TransientFailure> =>
  isChainConflict(error)
    ? Effect.fail(new VersionConflict({ aggregate, id }))
    : classifyError(error).pipe(
        Option.flatMap(factsOf),
        Option.flatMap(({ constraint, table, detail }) =>
          Option.map(
            constraint,
            (name) =>
              new ConstraintViolated({
                aggregate,
                id,
                constraint: name,
                table,
                detail,
                cause: error,
              }),
          ),
        ),
        Option.match({ onNone: () => fromDriverError(error), onSome: Effect.fail }),
      );

/**
 * Instance `id` of `aggregate` stored in a shape its current schemas don't
 * decode: `StoredStateInvalid`, with the formatted issue and the error.
 */
export const storedStateInvalid =
  (aggregate: string, id: string) =>
  (error: Schema.SchemaError | { readonly message: string; readonly cause: unknown }) =>
    new StoredStateInvalid({
      aggregate,
      id,
      message: error.message,
      cause: Predicate.isTagged(error, "SchemaError") ? error : error.cause,
    });
