/**
 * An aggregate's repository on one leaf of an effect-drizzle-ext version
 * chain: an instance is a node, and the chain's head version is its
 * concurrency token.
 *
 * @module ChainRepository
 */
import {
  type ChainSnapshot,
  type ChainWrite,
  type LeafChain,
  VersionNotFound,
} from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import type { Aggregate, Tagged } from "@thomasfosterau/effect-domain/Aggregate";
import type * as Repository from "@thomasfosterau/effect-domain/Repository";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type ChainConflict, storedStateInvalid } from "./internal/failures.ts";
import { onChain } from "./internal/onChain.ts";

/**
 * How {@link layer} maps between an aggregate's state and the leaf's columns.
 */
export interface Options<Id, State, Stored, S, C, P, IE, VE, E, I, KL, KP, ST> {
  /** The leaf's chain, from `makeVersionChain(...)[leaf]`. */
  readonly chain: LeafChain<S, C, P, IE, VE, E, I, KL, KP, ST>;
  /** The database's `CurrentTransaction`, which every chain operation requires. */
  readonly CurrentTransaction: Context.Key<I, unknown>;
  /**
   * The aggregate's state at a stored version, in the encoded form the
   * aggregate's `stored` schema decodes (with no upgrade declared, its state
   * schema's encoded form).
   */
  readonly fromRow: (snapshot: ChainSnapshot<S, KL>, id: Id) => Stored;
  /**
   * The columns to write for a state, as the leaf's create state and as its
   * update patch. Give every column (`null` for an empty one): an absent key
   * carries the previous value forward.
   */
  readonly toRow: (state: State) => C & P;
  /** The acting account recorded on each version; absent, none. */
  readonly actor?: string;
}

const isVersionNotFound = Schema.is(VersionNotFound);

/**
 * `aggregate`'s repository over a version-chain leaf.
 *
 * - `load` reads the head and that version's snapshot, and decodes what
 *   `fromRow` makes of it with the aggregate's `stored` schema, so a declared
 *   upgrade reads older shapes. A state that doesn't decode fails
 *   `StoredStateInvalid`: versions are never rewritten, so one written under
 *   an older schema outlives a schema change. An unknown id, or a node whose
 *   head is a tombstone, is absent; the head's version missing from the
 *   chain is a defect.
 * - `save` without an expected version creates the node at version `0`; with
 *   one, it appends the next version only if the head is still the expected
 *   one. A taken id, a moved head or a concurrent writer's collision on the
 *   chain's `(id, version)` key all fail `VersionConflict` (`AGG-001`).
 * - A save that breaks another named unique, foreign key, check or exclusion
 *   constraint fails `ConstraintViolated` with the constraint's name, table
 *   and detail (`AGG-003`).
 * - A driver failure is `TransientFailure` when a retry may succeed, and a
 *   defect otherwise. Every operation requires `InTransaction` and runs on the
 *   open `CurrentTransaction`; called outside one, it dies.
 *
 * The node id is the aggregate id's encoded string, so the leaf's id column
 * must accept it (a UUID for derived trees).
 */
export const layer = <
  Name extends string,
  Id,
  State,
  Event extends Tagged,
  Command extends Tagged,
  Rejection,
  Stored,
  S,
  C,
  P,
  IE,
  VE,
  E,
  I,
  KL,
  KP,
  ST,
>(
  aggregate: Aggregate<Name, Id, State, Event, Command, Rejection>,
  options: Options<Id, State, Stored, S, C, P, IE, VE, E, I, KL, KP, ST>,
): Layer.Layer<Repository.For<Name>> => {
  const { chain, CurrentTransaction, fromRow, toRow } = options;
  const actor = options.actor;
  const encode = Schema.encodeSync(aggregate.id);
  const decodeStored = Schema.decodeUnknownEffect(aggregate.stored);
  const chainOps = onChain(CurrentTransaction, aggregate.name);

  const load = Effect.fn(`${aggregate.name}.load`)(function* (id: Id) {
    const key = encode(id);
    return yield* chainOps.read(
      Effect.gen(function* () {
        const head = yield* chain.head(key);
        if (Option.isNone(head) || head.value.action === "delete") {
          return Option.none<Repository.Loaded<State>>();
        }
        // The head was read in this transaction, so its version is on the chain.
        const snapshot = yield* Effect.catchIf(
          chain.getVersion(key, head.value.version),
          (error): error is VersionNotFound => isVersionNotFound(error),
          Effect.die,
        );
        const state = yield* Effect.mapError(
          decodeStored(fromRow(snapshot, id)),
          storedStateInvalid(aggregate.name, key),
        );

        return Option.some({ state, version: head.value.version });
      }),
    );
  });

  const save = Effect.fn(`${aggregate.name}.save`)(function* ({
    id,
    expected,
    state,
  }: Repository.Save<Id, State>) {
    const key = encode(id);
    const row = toRow(state);
    const write: Effect.Effect<ChainWrite, E | ChainConflict, I> = Option.match(expected, {
      onNone: () => chain.create({ id: key, state: row, actor }),
      onSome: (expectedVersion) => chain.update({ id: key, patch: row, actor, expectedVersion }),
    });
    return yield* chainOps.write(key, write);
  });

  return Layer.succeed(aggregate.Repository, aggregate.Repository.of({ load, save }));
};
