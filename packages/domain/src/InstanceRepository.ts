/**
 * The repository of an aggregate declared on a root type, over the version
 * chain of its {@link OntologyTree}: an instance is a node of its type's
 * leaf, a refinement is a chain move to a leaf below, and its open statements
 * are one document in effect-drizzle-ext-pg's document store.
 *
 * @module InstanceRepository
 */
import * as Aggregate from "@thomasfosterau/effect-domain/Aggregate";
import { VersionConflict } from "@thomasfosterau/effect-domain/Errors";
import { OpenStatement } from "@thomasfosterau/effect-domain";
import type * as Repository from "@thomasfosterau/effect-domain/Repository";
import type * as Type from "@thomasfosterau/effect-domain/Type";
import * as Array from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { type ChainConflict, storedStateInvalid } from "./internal/failures.ts";
import { encodeFields, localeLevel, localisationOf, storedFields } from "./internal/fields.ts";
import { onChain } from "./internal/onChain.ts";
import type { ChainTables, VersionChain } from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import type { StoredDocumentInvalid } from "@thomasfosterau/effect-drizzle-ext-pg/Documents";
import type { OntologySpec } from "./OntologyTree.ts";
import { STATEMENTS_FIELD } from "./OntologyTree.ts";

/** A row of a leaf's chain state: every column on its path, by field key. */
type Row = Readonly<Record<string, unknown>>;

/** A leaf's keyed level: each key's columns, by key. */
type Keyed = Readonly<Record<string, Row>>;

/**
 * The operations this module uses on one leaf of `makeVersionChain(...)`:
 * every `LeafChain` has them. `E` is the driver's failure, `I` the
 * `CurrentTransaction` key.
 */
export interface LeafStore<E, I> {
  load(id: string): Effect.Effect<
    Option.Option<{
      readonly state: Row;
      readonly version: bigint;
      readonly action: string;
      readonly keyed: Keyed;
    }>,
    E,
    I
  >;
  create(input: {
    readonly id: string;
    readonly state: Row;
    readonly keyed?: Keyed;
    readonly actor: string | undefined;
  }): Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>;
  update(input: {
    readonly id: string;
    readonly patch: Row;
    readonly keyed?: Readonly<Record<string, Row | null>>;
    readonly actor: string | undefined;
    readonly expectedVersion: bigint;
  }): Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>;
  refine(input: {
    readonly id: string;
    readonly from: string;
    readonly patch: Row;
    readonly keyed?: Keyed;
    readonly actor: string | undefined;
    readonly expectedVersion: bigint;
  }): Effect.Effect<{ readonly version: bigint }, E | ChainConflict, I>;
}

/**
 * The document store open statements are kept in:
 * `makeDocumentStore({ table, document: Schema.toCodecJson(OpenStatement.Statements), CurrentTransaction })`.
 */
export interface StatementStore<E, I> {
  put(
    document: OpenStatement.Statements,
  ): Effect.Effect<{ readonly hash: string }, E | Schema.SchemaError, I>;
  get(
    hash: string,
  ): Effect.Effect<Option.Option<OpenStatement.Statements>, E | StoredDocumentInvalid, I>;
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
export type Rooted<Root extends Type.Any, Members extends Type.Any, Id> = Aggregate.Aggregate<
  Root["name"],
  Id,
  Type.Instance<Members>,
  Aggregate.Tagged,
  Aggregate.Tagged,
  unknown
> & { readonly root: Root; readonly members: ReadonlyArray<Members> };

const encodeStatements = Schema.encodeEffect(OpenStatement.Statements);

/** `option`'s value, or a defect saying `message`: for a state only a broken invariant reaches. */
const orDefect = <A>(option: Option.Option<A>, message: string): Effect.Effect<A> =>
  Option.match(option, { onNone: () => Effect.die(message), onSome: Effect.succeed });

/** The holder whose type is below every other's: the leaf the node is of. */
const mostSpecific = <H extends { readonly member: Type.Any }>(found: ReadonlyArray<H>) =>
  Array.findFirst(found, ({ member }) =>
    Array.every(found, (other) => Array.contains(member.ancestors, other.member.name)),
  );

/**
 * `aggregate`'s repository over the leaves of its tree, keyed by the root's
 * id encoded as a string (a UUID for a derived tree).
 *
 * - `load` finds the leaf the node is of (the most specific leaf with a head
 *   for it: one read per member type), reads its open statements and, for a
 *   type with translatable fields, its locales, and decodes the instance with
 *   the aggregate's `stored` schema, so a declared upgrade reads older
 *   shapes. Versions and documents are never rewritten, so a row written
 *   under an older schema outlives a schema change: one that doesn't decode
 *   (its fields, its open statements or its locales) fails
 *   `StoredStateInvalid`. A tombstoned or unknown id is absent; a hash whose
 *   statements document is missing is a defect, since documents are never
 *   deleted.
 * - `save` without an expected version creates the node on its type's leaf,
 *   at version `0`. With one, it updates the node on its leaf, or, when the
 *   instance's type is below the node's leaf, refines the node to it in one
 *   chain write (`TYPE-001` is the kernel's). A moved head, a taken id or a
 *   concurrent writer fails `VersionConflict` (`AGG-001`), and a named
 *   constraint violation (a relationship's foreign key, say) `ConstraintViolated`
 *   (`AGG-003`).
 * - Every column of the type is written in its schema's encoded form (`null`
 *   for an absent optional field), so nothing carries forward unseen. Open
 *   statements are stored as one document whose hash the root's level keeps;
 *   none is `null`. Locales are the leaf's keyed `locale` level (see
 *   `OntologyTree`), written whole on every save.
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
  const decodeStored = Schema.decodeUnknownEffect(aggregate.stored);
  const typeOf = (name: string): Effect.Effect<Members> =>
    orDefect(
      Array.findFirst(aggregate.members, (member) => member.name === name),
      `${name} is not in ${aggregate.name}'s aggregate`,
    );

  /** The leaf of `name`: the tree was derived from this aggregate, so it has every member's. */
  const leafOf = (name: string): Effect.Effect<LeafStore<E, I>> =>
    orDefect(
      Record.get(chain, name),
      `no chain for type ${name}: derive the tree with OntologyTree`,
    );

  const chainOps = onChain(CurrentTransaction, aggregate.name);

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
      Array.getSomes,
    );

  /** The open statements `row` names, in their encoded form, as `stored` decodes them. */
  const statementsOf = (key: string, row: Row) =>
    Option.match(Option.filter(Record.get(row, STATEMENTS_FIELD), Predicate.isString), {
      onNone: () => Effect.succeed<OpenStatement.Statements>([]),
      onSome: (hash) =>
        Effect.flatMap(
          Effect.catchIf(
            statements.get(hash),
            (error): error is StoredDocumentInvalid =>
              Predicate.isTagged(error, "StoredDocumentInvalid"),
            (error) => Effect.fail(storedStateInvalid(aggregate.name, key)(error)),
          ),
          (stored) =>
            orDefect(stored, `${aggregate.name} ${key}: open statements ${hash} are missing`),
        ),
    }).pipe(
      // The store decoded them, so they encode again.
      Effect.flatMap((open) => Effect.orDie(encodeStatements(open))),
    );

  const load = Effect.fn(`${aggregate.name}.load`)(function* (id: Id) {
    const key = encode(id);
    const invalid = storedStateInvalid(aggregate.name, key);
    const loaded = yield* chainOps.read(
      Effect.gen(function* () {
        const found = yield* Effect.map(holders(key), mostSpecific);
        if (Option.isNone(found)) {
          return Option.none<Repository.Loaded<Type.Instance<Members>>>();
        }
        const { member, snapshot } = found.value;
        const open = yield* statementsOf(key, snapshot.state);
        const localisation = yield* Effect.mapError(
          localisationOf(member, snapshot.keyed),
          invalid,
        );
        const instance = yield* Effect.mapError(
          decodeStored({
            type: member.name,
            fields: storedFields(member.fields, snapshot.state),
            statements: open,
            ...(Option.isSome(localisation) && { localisation: localisation.value }),
          }),
          invalid,
        );

        return Option.some({ state: instance, version: snapshot.version });
      }),
    );
    return yield* Aggregate.scopeLoaded(aggregate, id, loaded);
  });

  /** Every column of `type`'s path: the instance's value encoded, `null` when absent, and the statements' hash. */
  const rowOf = (type: Members, instance: Type.Instance<Members>) =>
    Effect.zipWith(
      encodeFields(type.fields, instance.fields),
      Array.isReadonlyArrayNonEmpty(instance.statements)
        ? Effect.map(statements.put(instance.statements), ({ hash }) => hash)
        : Effect.succeed(null),
      (fields, hash) => ({ ...fields, [STATEMENTS_FIELD]: hash }),
    );

  /** The leaf above `type` the node is of now, when `type`'s own leaf has no head for it. */
  const refinedFrom = (key: string, type: Members) =>
    Effect.map(holders(key), (found) =>
      mostSpecific(
        Array.filter(
          found,
          ({ member }) => member.name !== type.name && Array.contains(type.ancestors, member.name),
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
      const keyed = yield* localeLevel(type, state);
      if (Option.isNone(expected)) {
        return yield* leaf.create({ id: key, state: row, keyed, actor });
      }
      const expectedVersion = expected.value;
      const own = yield* leaf.load(key);
      if (Option.isSome(own)) {
        // A locale the instance no longer carries is dropped; the rest are written whole.
        const dropped = Record.map(
          Record.filter(own.value.keyed, (_, tag) => !Record.has(keyed, tag)),
          () => null,
        );
        return yield* leaf.update({
          id: key,
          patch: row,
          keyed: { ...dropped, ...keyed },
          actor,
          expectedVersion,
        });
      }
      const from = yield* refinedFrom(key, type);
      if (Option.isNone(from)) {
        return yield* new VersionConflict({ aggregate: aggregate.name, id: key });
      }
      return yield* leaf.refine({
        id: key,
        from: from.value.member.name,
        patch: row,
        keyed,
        actor,
        expectedVersion,
      });
    });
    return yield* chainOps.write(key, write());
  });

  return Layer.succeed(aggregate.Repository, aggregate.Repository.of({ load, save }));
};
