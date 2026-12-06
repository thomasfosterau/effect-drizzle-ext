/**
 * The repository of an aggregate declared on a root type, over the version
 * chain of its {@link OntologyTree}: an instance is a node of its type's
 * leaf, a refinement is a chain move to a leaf below, and its open statements
 * are one document in effect-drizzle-ext-pg's document store.
 *
 * @module InstanceRepository
 */
import type { Aggregate, Tagged } from "@thomasfosterau/effect-domain/Aggregate";
import { VersionConflict } from "@thomasfosterau/effect-domain/Errors";
import type { OpenStatement } from "@thomasfosterau/effect-domain";
import type * as Repository from "@thomasfosterau/effect-domain/Repository";
import type * as Type from "@thomasfosterau/effect-domain/Type";
import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Schema from "effect/Schema";
import { type ChainConflict, fromWriteError } from "./internal/failures.ts";
import type { ChainTables, VersionChain } from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import type { OntologySpec } from "./OntologyTree.ts";
import { STATEMENTS_FIELD } from "./OntologyTree.ts";
import { currentTransaction, fromDriverError } from "./Transaction.ts";

/** A row of a leaf's chain state: every column on its path, by field key. */
type Row = Readonly<Record<string, unknown>>;

/**
 * The operations this module uses on one leaf of `makeVersionChain(...)`:
 * every `LeafChain` has them. `E` is the driver's failure, `I` the
 * `CurrentTransaction` key.
 */
export interface LeafStore<E, I> {
  load(
    id: string,
  ): Effect.Effect<
    Option.Option<{ readonly state: Row; readonly version: bigint; readonly action: string }>,
    E,
    I
  >;
  create(input: {
    readonly id: string;
    readonly state: Row;
    readonly actor: string | undefined;
  }): Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>;
  update(input: {
    readonly id: string;
    readonly patch: Row;
    readonly actor: string | undefined;
    readonly expectedVersion: bigint;
  }): Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>;
  refine(input: {
    readonly id: string;
    readonly from: string;
    readonly patch: Row;
    readonly actor: string | undefined;
    readonly expectedVersion: bigint;
  }): Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>;
}

/**
 * The document store open statements are kept in:
 * `makeDocumentStore({ table, document: Schema.toCodecJson(OpenStatement.Statements), CurrentTransaction })`.
 */
export interface StatementStore<E, I> {
  put(document: OpenStatement.Statements): Effect.Effect<{ readonly hash: string }, E, I>;
  get(hash: string): Effect.Effect<Option.Option<OpenStatement.Statements>, E, I>;
}

/** What {@link layer} stores an aggregate's instances on. */
export interface Options<T extends ChainTables, E, I> {
  /** The tree's chains, a leaf per type: `makeVersionChain({ tree: OntologyTree.make(aggregate), … })`. */
  readonly chain: VersionChain<OntologySpec, T, E, I>;
  /** Where open statements go. */
  readonly statements: StatementStore<E, I>;
  /** The database's `CurrentTransaction`, which every chain operation requires. */
  readonly CurrentTransaction: Context.Key<I, unknown>;
  /** The acting account recorded on each version; absent, none. */
  readonly actor?: string;
}

/** The aggregate {@link layer} stores: one declared on a root type. */
export type Rooted<Root extends Type.Any, Members extends Type.Any, Id> = Aggregate<
  Root["name"],
  Id,
  Type.Instance<Members>,
  Tagged,
  Tagged,
  unknown
> & { readonly root: Root; readonly members: ReadonlyArray<Members> };

/** `option`'s value, or a defect saying `message`: for a state only a broken invariant reaches. */
const orDefect = <A>(option: Option.Option<A>, message: string): Effect.Effect<A> =>
  Option.match(option, { onNone: () => Effect.die(message), onSome: Effect.succeed });

/** The holder whose type is below every other's: the leaf the node is of. */
const mostSpecific = <H extends { readonly member: Type.Any }>(found: ReadonlyArray<H>) =>
  Arr.findFirst(found, ({ member }) =>
    Arr.every(found, (other) => Arr.contains(member.ancestors, other.member.name)),
  );

/** `fields` without `null`s, the way an optional column reads back as absent. */
const present = (row: Row): Row =>
  R.filter(row, (value, key) => key !== STATEMENTS_FIELD && !P.isNull(value));

/**
 * `aggregate`'s repository over the leaves of its tree, keyed by the root's
 * id encoded as a string (a UUID for a derived tree).
 *
 * - `load` finds the leaf the node is of (the most specific leaf with a head
 *   for it: one read per member type), decodes its fields with the type's
 *   schema and reads its open statements. A tombstoned or unknown id is absent.
 * - `save` without an expected version creates the node on its type's leaf,
 *   at version `0`. With one, it updates the node on its leaf, or, when the
 *   instance's type is below the node's leaf, refines the node to it in one
 *   chain write (`TYPE-001` is the kernel's). A moved head, a taken id or a
 *   concurrent writer fails `VersionConflict` (`AGG-001`), and a named
 *   constraint violation (a relationship's foreign key, say) `ConstraintViolated`
 *   (`AGG-003`).
 * - Every column of the type is written (`null` for an absent optional
 *   field), so nothing carries forward unseen. Open statements are stored as
 *   one document whose hash the root's level keeps; none is `null`.
 *
 * Every operation requires `InTransaction` and runs on the open
 * `CurrentTransaction`; called outside one, it dies.
 */
export const layer = <
  Root extends Type.Any,
  Members extends Type.Any,
  Id,
  T extends ChainTables,
  E,
  I,
>(
  aggregate: Rooted<Root, Members, Id>,
  options: Options<T, E, I>,
): Layer.Layer<Repository.For<Root["name"]>> => {
  const { statements, CurrentTransaction, actor } = options;
  // SAFETY: an `OntologySpec`'s level names are runtime strings, so the chain's
  // per-leaf refinement targets type as `never`; every leaf has these operations.
  const chain = options.chain as unknown as Readonly<Record<string, LeafStore<E, I>>>;
  const encode = Schema.encodeSync(aggregate.id);
  const typeOf = (name: string): Effect.Effect<Members> =>
    orDefect(
      Arr.findFirst(aggregate.members, (member) => member.name === name),
      `${name} is not in ${aggregate.name}'s aggregate`,
    );

  /** The leaf of `name`: the tree was derived from this aggregate, so it has every member's. */
  const leafOf = (name: string): Effect.Effect<LeafStore<E, I>> =>
    orDefect(R.get(chain, name), `no chain for type ${name}: derive the tree with OntologyTree`);

  const onTransaction = <A, E2>(operation: Effect.Effect<A, E2, I>) =>
    Effect.provideServiceEffect(
      operation,
      CurrentTransaction,
      currentTransaction(CurrentTransaction, `${aggregate.name} repository`),
    );

  /** The member types holding a live node at `key`, each with its snapshot. */
  const holders = (key: string) =>
    Effect.map(
      Effect.forEach(
        aggregate.members,
        (member) =>
          Effect.map(
            Effect.flatMap(leafOf(member.name), (leaf) => leaf.load(key)),
            (found) =>
              Option.map(
                Option.filter(found, (snapshot) => snapshot.action !== "delete"),
                (snapshot) => ({ member, snapshot }),
              ),
          ),
        { concurrency: 1 },
      ),
      Arr.getSomes,
    );

  const statementsOf = (row: Row) =>
    Option.match(Option.filter(R.get(row, STATEMENTS_FIELD), P.isString), {
      onNone: () => Effect.succeed<OpenStatement.Statements>([]),
      onSome: (hash) =>
        Effect.flatMap(statements.get(hash), (stored) =>
          orDefect(stored, `open statements ${hash} are missing`),
        ),
    });

  const load = Effect.fn(`${aggregate.name}.load`)(function* (id: Id) {
    const key = encode(id);
    return yield* onTransaction(
      Effect.gen(function* () {
        const found = yield* Effect.map(holders(key), mostSpecific);
        if (Option.isNone(found)) {
          return Option.none<Repository.Loaded<Type.Instance<Members>>>();
        }
        const { member, snapshot } = found.value;
        const fields = yield* Schema.decodeEffect(Schema.toType(member.schema))(
          present(snapshot.state),
        ).pipe(Effect.orDie);
        const open = yield* statementsOf(snapshot.state);
        const instance = yield* Schema.decodeEffect(Schema.toType(member.instance))({
          type: member.name,
          fields,
          statements: open,
        }).pipe(Effect.orDie);
        return Option.some({
          // SAFETY: decoded by the schema of a member's instance.
          state: instance as Type.Instance<Members>,
          version: snapshot.version,
        });
      }),
    ).pipe(Effect.catch(fromDriverError));
  });

  /** Every column of `type`'s path: the instance's value, `null` when absent, and the statements' hash. */
  const rowOf = (type: Members, instance: Type.Instance<Members>) =>
    Effect.map(
      Arr.isReadonlyArrayNonEmpty(instance.statements)
        ? Effect.map(statements.put(instance.statements), ({ hash }) => hash)
        : Effect.succeed(null),
      (hash) => ({
        ...R.map(type.fields, () => null),
        ...instance.fields,
        [STATEMENTS_FIELD]: hash,
      }),
    );

  /** The leaf above `type` the node is of now, when `type`'s own leaf has no head for it. */
  const refinedFrom = (key: string, type: Members) =>
    Effect.map(holders(key), (found) =>
      mostSpecific(
        Arr.filter(
          found,
          ({ member }) => member.name !== type.name && Arr.contains(type.ancestors, member.name),
        ),
      ),
    );

  const save = Effect.fn(`${aggregate.name}.save`)(function* ({
    id,
    expected,
    state,
  }: Repository.Save<Id, Type.Instance<Members>>) {
    const key = encode(id);
    const type = yield* typeOf(state.type);
    const write = Effect.fnUntraced(function* () {
      const leaf = yield* leafOf(type.name);
      const row = yield* rowOf(type, state);
      if (Option.isNone(expected)) {
        return yield* leaf.create({ id: key, state: row, actor });
      }
      const expectedVersion = expected.value;
      const own = yield* leaf.load(key);
      if (Option.isSome(own)) {
        return yield* leaf.update({ id: key, patch: row, actor, expectedVersion });
      }
      const from = yield* refinedFrom(key, type);
      if (Option.isNone(from)) {
        return yield* new VersionConflict({ aggregate: aggregate.name, id: key });
      }
      return yield* leaf.refine({
        id: key,
        from: from.value.member.name,
        patch: row,
        actor,
        expectedVersion,
      });
    });
    const written = yield* onTransaction(write()).pipe(
      Effect.catch((error) => fromWriteError(aggregate.name, key, error)),
    );
    return written.version;
  });

  return Layer.succeed(aggregate.Repository, aggregate.Repository.of({ load, save }));
};
