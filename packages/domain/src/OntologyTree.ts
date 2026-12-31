/**
 * The level tree of one aggregate of an effect-domain ontology: a level per
 * type in the root's aggregate, under its supertypes, carrying the fields the
 * type declares (each `dbColumn`-annotated), so `makeTreeTables` derives the
 * tables and `makeVersionChain` the chains an `InstanceRepository` stores on.
 * A type with translatable fields also gets a keyed `locale` level.
 *
 * @module OntologyTree
 */
import { dbColumn, defineTree, readDbColumn } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import type { Tree } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import * as Locale from "@thomasfosterau/effect-domain/Locale";
import type * as Type from "@thomasfosterau/effect-domain/Type";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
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

/** The key of a localised leaf's keyed level: one row per instance, locale and version. */
export const LOCALE_KEY = "locale";

/** The keyed field holding translatable field `field` in one locale. */
export const translationField = (field: string): string => `${field}InLocale`;

/**
 * The keyed level's own columns, beside one translation column per
 * translatable field: whether the locale is the instance's base (whose text
 * is in the declared fields' columns, so its translation columns are `null`),
 * the locale's revision, and its lineage as JSON (`null` for none). The
 * builder registry needs `integer`, `boolean` and `text` kinds for them.
 */
export const localeColumns = {
  localeBase: dbColumn(Schema.Boolean, { column: "locale_base", pg: "boolean", notNull: true }),
  localeRevision: dbColumn(Schema.Int, { column: "locale_revision", pg: "integer", notNull: true }),
  localeLineage: dbColumn(Schema.NullOr(Schema.String), {
    column: "locale_lineage",
    pg: "text",
    notNull: false,
  }),
} as const;

/** One level of an ontology's tree: a leaf, since every type is instantiable. */
export interface OntologyLevel {
  readonly parent?: string | ReadonlyArray<string>;
  readonly leaf: Schema.Struct.Fields;
  readonly keyed?: { readonly name: string; readonly columns: Schema.Struct.Fields };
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
  const inherited = Array.flatMap(type.supertypes, (supertype) => Record.keys(supertype.fields));
  return Record.filter(type.declared, (_, key) => !Array.contains(inherited, key));
};

/**
 * The translation columns of `type`'s translatable fields: each field's own
 * column kind under `<column>_in_locale`, nullable, since a facet may leave a
 * field to the base locale.
 */
const translationColumns = (type: Type.Any): Schema.Struct.Fields =>
  Record.fromEntries(
    Array.flatMap(Locale.translatable(type), (field) =>
      Array.fromOption(
        Option.map(
          Option.flatMap(Record.get(type.fields, field), (schema) =>
            Option.map(readDbColumn(schema), (meta) => [schema, meta] as const),
          ),
          ([schema, meta]) =>
            [
              translationField(field),
              dbColumn(Schema.NullOr(schema), {
                column: `${meta.column}_in_locale`,
                pg: meta.pg,
                notNull: false,
              }),
            ] as const,
        ),
      ),
    ),
  );

/**
 * The tree declaration for `aggregate`, in the order of its members (the
 * root first): each type's level is named after the type, its parents are its
 * supertypes in the aggregate, and its leaf is the fields it declares beyond
 * theirs. The root's level adds {@link statementsColumn}. A narrowed field
 * keeps the column of the supertype that declared it. A type with
 * translatable fields (its own or inherited) has a keyed {@link LOCALE_KEY}
 * level: a row per locale its instance carries, holding
 * {@link translationField}s and {@link localeColumns}.
 */
export const spec = (aggregate: Rooted): OntologySpec =>
  Record.fromEntries(
    Array.map(aggregate.members, (type) => {
      const parents = Array.filter(
        Array.map(type.supertypes, (supertype) => supertype.name),
        (name) => Array.some(aggregate.members, (member) => member.name === name),
      );
      return [
        type.name,
        {
          ...(Array.isArrayNonEmpty(parents) && {
            parent: parents.length === 1 ? parents[0] : parents,
          }),
          leaf:
            type.name === aggregate.root.name
              ? { ...ownFields(type), [STATEMENTS_FIELD]: statementsColumn }
              : ownFields(type),
          ...(Array.isReadonlyArrayNonEmpty(Locale.translatable(type)) && {
            keyed: {
              name: LOCALE_KEY,
              columns: { ...translationColumns(type), ...localeColumns },
            },
          }),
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
