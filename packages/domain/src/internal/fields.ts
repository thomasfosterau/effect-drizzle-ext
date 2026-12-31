/**
 * How declared fields and an instance's locales meet their columns: values
 * are stored in their schema's encoded form, an absent optional field as
 * `null`, and a localised leaf's keyed `locale` level holds a row per locale.
 */
import * as Locale from "@thomasfosterau/effect-domain/Locale";
import type * as Type from "@thomasfosterau/effect-domain/Type";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { translationField } from "../OntologyTree.ts";

/** Column values keyed by field. */
export type Row = Readonly<Record<string, unknown>>;

/** Whether a field may be absent, so a `null` column reads back as no key. */
const isOptional = (schema: Schema.Constraint): boolean =>
  Predicate.hasProperty(schema, "ast") && SchemaAST.isOptional(schema.ast);

/**
 * `fields` as one codec. SAFETY: a stored type's fields are plain data
 * schemas, which decode and encode without services.
 */
const codec = (fields: Schema.Struct.Fields): Schema.Codec<Row, Row> =>
  Schema.Struct(fields) as unknown as Schema.Codec<Row, Row>;

/** `values` encoded by `fields`' schemas, every field present: `null` for an absent one. */
export const encodeFields = (fields: Schema.Struct.Fields, values: Row): Effect.Effect<Row> =>
  Schema.encodeEffect(codec(fields))(values).pipe(
    Effect.map((encoded) => ({ ...Record.map(fields, () => null), ...encoded })),
    Effect.orDie,
  );

/**
 * `row`'s values for `fields` in their encoded form: a `null` column of an
 * optional field is an absent key; columns outside `fields` are ignored.
 */
export const storedFields = (fields: Schema.Struct.Fields, row: Row): Row =>
  Record.filterMap(fields, (schema, key) => {
    const value = row[key];
    return Predicate.isNull(value) && isOptional(schema)
      ? Result.failVoid
      : Result.succeed(value === undefined ? null : value);
  });

/**
 * `row`'s values for `fields`, decoded (see {@link storedFields}). Fails
 * `SchemaError` for a row written under a schema the current one doesn't
 * accept.
 */
export const decodeFields = (
  fields: Schema.Struct.Fields,
  row: Row,
): Effect.Effect<Row, Schema.SchemaError> =>
  Schema.decodeEffect(codec(fields))(storedFields(fields, row));

const LineageJson = Schema.fromJsonString(Locale.Lineage);

/** One locale's row in the keyed level, encoded. */
const localeRow = (
  type: Type.Any,
  translations: Row,
  facet: {
    readonly base: boolean;
    readonly revision: number;
    readonly lineage: Option.Option<Locale.Lineage>;
  },
): Effect.Effect<Row> =>
  Effect.gen(function* () {
    const encoded = yield* encodeFields(
      Record.filter(type.fields, (_, key) => Record.has(translations, key)),
      translations,
    );
    const lineage = yield* Option.match(facet.lineage, {
      onNone: () => Effect.succeed(null),
      onSome: (value) => Effect.orDie(Schema.encodeEffect(LineageJson)(value)),
    });

    return {
      ...Record.fromEntries(
        Array.map(Locale.translatable(type), (field) => [translationField(field), null]),
      ),
      ...Record.mapKeys(encoded, translationField),
      localeBase: facet.base,
      localeRevision: facet.revision,
      localeLineage: lineage,
    };
  });

/**
 * The keyed `locale` level of `instance`: its base locale's row (its text is
 * in the declared fields) and a row per facet. `{}` for a type without
 * translatable fields, or an instance no locale has been written for.
 */
export const localeLevel = (
  type: Type.Any,
  instance: Type.Instance<Type.Any>,
): Effect.Effect<Readonly<Record<string, Row>>> =>
  Option.match(Option.fromNullishOr(instance.localisation), {
    onNone: () => Effect.succeed({}),
    onSome: (localisation) =>
      Effect.map(
        Effect.all(
          {
            base: localeRow(
              type,
              {},
              { base: true, revision: localisation.revision, lineage: Option.none() },
            ),
            facets: Effect.all(
              Record.map(localisation.facets, (facet) =>
                localeRow(type, facet.fields, {
                  base: false,
                  revision: facet.revision,
                  lineage: facet.lineage,
                }),
              ),
              { concurrency: 1 },
            ),
          },
          { concurrency: 1 },
        ),
        ({ base, facets }) => ({ ...facets, [localisation.base]: base }),
      ),
  });

/**
 * The `localisation` a keyed `locale` level holds; none for an empty level.
 * Fails `SchemaError` for a facet the type's current schemas don't decode.
 */
export const localisationOf = (
  type: Type.Any,
  level: Readonly<Record<string, Row>>,
): Effect.Effect<Option.Option<Locale.Localisation>, Schema.SchemaError> => {
  const entries = Record.toEntries(level);
  return Option.match(
    Array.findFirst(entries, ([, row]) => row["localeBase"] === true),
    {
      onNone: () => Effect.succeedNone,
      onSome: ([base, baseRow]) =>
        Effect.gen(function* () {
          const translatable = Locale.translatable(type);
          const facets = yield* Effect.forEach(
            Array.filter(entries, ([tag]) => tag !== base),
            Effect.fnUntraced(function* ([tag, row]) {
              const present = Record.filterMap(
                Record.fromEntries(
                  Array.map(translatable, (field) => [field, row[translationField(field)]]),
                ),
                (value) => (Predicate.isNullish(value) ? Result.failVoid : Result.succeed(value)),
              );
              const fields = yield* decodeFields(
                Record.filter(type.fields, (_, key) => Record.has(present, key)),
                present,
              );
              const lineage = yield* Option.match(
                Option.filter(Option.fromNullishOr(row["localeLineage"]), Predicate.isString),
                {
                  onNone: () => Effect.succeedNone,
                  onSome: (json) => Effect.asSome(Schema.decodeEffect(LineageJson)(json)),
                },
              );

              const facet: Locale.Facet = {
                fields,
                revision: Number(row["localeRevision"]),
                lineage,
              };
              return [Locale.Tag.make(tag), facet] as const;
            }),
            { concurrency: 1 },
          );

          return Option.some({
            base: Locale.Tag.make(base),
            revision: Number(baseRow["localeRevision"]),
            facets: Record.fromEntries(facets),
          });
        }),
    },
  );
};
