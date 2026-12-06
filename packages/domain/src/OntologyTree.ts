/**
 * The level tree of one aggregate of an effect-domain ontology: a level per
 * type in the root's aggregate, under its supertypes, carrying the fields the
 * type declares (each `dbColumn`-annotated), so `makeTreeTables` derives the
 * tables and `makeVersionChain` the chains an `InstanceRepository` stores on.
 *
 * @module OntologyTree
 */
import { dbColumn, defineTree } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import type { Tree } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import type * as Type from "@thomasfosterau/effect-domain/Type";
import * as Arr from "effect/Array";
import * as R from "effect/Record";
import * as Schema from "effect/Schema";

/** The field key of the column holding an instance's open statements, as a document hash. */
export const STATEMENTS_FIELD = "openStatements";

/**
 * The column {@link STATEMENTS_FIELD} is stored in: a nullable `text` column
 * on the root type's level, so the builder registry needs a `text` kind.
 */
export const statementsColumn = dbColumn(Schema.NullOr(Schema.String), {
  column: "open_statements",
  pg: "text",
  notNull: false,
});

/** One level of an ontology's tree: a leaf, since every type is instantiable. */
export interface OntologyLevel {
  readonly parent?: string | ReadonlyArray<string>;
  readonly leaf: Schema.Struct.Fields;
}

/** The declaration {@link make} builds: a level per type, keyed by the type's name. */
export type OntologySpec = Readonly<Record<string, OntologyLevel>>;

/** The aggregate a tree is derived for: its root and the types it covers. */
export interface Rooted {
  readonly root: Type.Any;
  readonly members: ReadonlyArray<Type.Any>;
}

/** The fields `type` declares that no supertype in `members` already holds: the columns its level adds. */
const ownFields = (type: Type.Any): Schema.Struct.Fields => {
  const inherited = Arr.flatMap(type.supertypes, (supertype) => R.keys(supertype.fields));
  return R.filter(type.declared, (_, key) => !Arr.contains(inherited, key));
};

/**
 * The tree declaration for `aggregate`, in the order of its members (the
 * root first): each type's level is named after the type, its parents are its
 * supertypes in the aggregate, and its leaf is the fields it declares beyond
 * theirs. The root's level adds {@link statementsColumn}. A narrowed field
 * keeps the column of the supertype that declared it.
 */
export const spec = (aggregate: Rooted): OntologySpec =>
  R.fromEntries(
    Arr.map(aggregate.members, (type) => {
      const parents = Arr.filter(
        Arr.map(type.supertypes, (supertype) => supertype.name),
        (name) => Arr.some(aggregate.members, (member) => member.name === name),
      );
      return [
        type.name,
        {
          ...(Arr.isArrayNonEmpty(parents) && {
            parent: parents.length === 1 ? parents[0] : parents,
          }),
          leaf:
            type.name === aggregate.root.name
              ? { ...ownFields(type), [STATEMENTS_FIELD]: statementsColumn }
              : ownFields(type),
        },
      ] as const;
    }),
  );

/**
 * `defineTree` over a declaration whose level names are runtime values. Its
 * literal-key parent check cannot type a `Record<string, …>`, so the
 * declaration is checked at module load only, as `defineTree` checks it.
 */
// SAFETY: `defineTree` checks every parent name at run time and throws `DerivationError`.
const checked = defineTree as unknown as (declaration: OntologySpec) => Tree<OntologySpec>;

/**
 * {@link spec}, checked by `defineTree`. Throws `DerivationError` at module
 * load when a field the aggregate stores has no `dbColumn` annotation, or two
 * types on one path declare the same column.
 */
export const make = (aggregate: Rooted): Tree<OntologySpec> => checked(spec(aggregate));
