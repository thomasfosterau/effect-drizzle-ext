/**
 * Migrations for what drizzle-kit doesn't manage (extensions, domains,
 * composite types, functions, triggers): `generateMigrations`, which
 * writes them around drizzle-kit's own migration, and the `checkExtrasDrift`
 * gate. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/pg/tooling.md).
 *
 * @module internal/extras
 */

import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

/** The file, inside a migration directory, that records the extras state after that migration. */
export const EXTRAS_STATE_FILE = "extras.json";

const BREAKPOINT = "\n--> statement-breakpoint\n";

// ── Declarations ────────────────────────────────────────────────────────

/** An extension, as declared and as recorded. Extensions are database-wide, so `name` is the key. */
export const Extension = Schema.Struct({
  name: Schema.String,
  schema: Schema.String,
  version: Schema.OptionFromOptionalKey(Schema.String),
});

/** An extension, as {@link extension} returns it. */
export type Extension = typeof Extension.Type;

/** A domain, as declared and as recorded; `schema` + `name` is the key. */
export const Domain = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  type: Schema.String,
  isNotNull: Schema.Boolean,
  default: Schema.OptionFromOptionalKey(Schema.String),
  checks: Schema.Array(Schema.Struct({ name: Schema.String, expression: Schema.String })),
});

/** A domain, as {@link domain} returns it. */
export type Domain = typeof Domain.Type;

/** A composite type, as declared and as recorded; `schema` + `name` is the key. */
export const CompositeType = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  attributes: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })),
});

/** A composite type, as {@link compositeType} returns it. */
export type CompositeType = typeof CompositeType.Type;

/** A function's volatility; Postgres assumes `VOLATILE` when none is given. */
export const Volatility = Schema.Literals(["IMMUTABLE", "STABLE", "VOLATILE"]);

/** A function's volatility, as {@link Volatility} decodes it. */
export type Volatility = typeof Volatility.Type;

/**
 * A function, as declared and as recorded. Postgres keys a function on its
 * schema, name and argument types, and so does the plan.
 */
export const SqlFunction = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  args: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })),
  returns: Schema.String,
  language: Schema.String,
  body: Schema.String,
  volatility: Schema.OptionFromOptionalKey(Volatility),
});

/** A function, as {@link fn} returns it. */
export type SqlFunction = typeof SqlFunction.Type;

/** When a trigger fires, relative to its event. */
export const TriggerTiming = Schema.Literals(["BEFORE", "AFTER", "INSTEAD OF"]);

/** A trigger's timing, as {@link TriggerTiming} decodes it. */
export type TriggerTiming = typeof TriggerTiming.Type;

/** An event a trigger fires on. */
export const TriggerEvent = Schema.Literals(["INSERT", "UPDATE", "DELETE", "TRUNCATE"]);

/** A trigger event, as {@link TriggerEvent} decodes it. */
export type TriggerEvent = typeof TriggerEvent.Type;

/**
 * A trigger, as declared and as recorded; `schema` + `table` + `name` is the
 * key, `schema` being the table's. `function` names the trigger function,
 * which takes no arguments.
 */
export const Trigger = Schema.Struct({
  schema: Schema.String,
  table: Schema.String,
  name: Schema.String,
  timing: TriggerTiming,
  events: Schema.NonEmptyArray(TriggerEvent),
  forEach: Schema.Literals(["ROW", "STATEMENT"]),
  when: Schema.OptionFromOptionalKey(Schema.String),
  function: Schema.Struct({ schema: Schema.String, name: Schema.String }),
});

/** A trigger, as {@link trigger} returns it. */
export type Trigger = typeof Trigger.Type;

/** The extras an application declares; each list is in creation order. */
export interface Extras {
  readonly extensions?: ReadonlyArray<Extension>;
  readonly domains?: ReadonlyArray<Domain>;
  readonly compositeTypes?: ReadonlyArray<CompositeType>;
  readonly functions?: ReadonlyArray<SqlFunction>;
  readonly triggers?: ReadonlyArray<Trigger>;
}

/** The options {@link extension} takes. */
export interface ExtensionOptions {
  /** The schema the extension's objects are created in; `public` when absent. */
  readonly schema?: string;
  /** The version to install, or to `ALTER EXTENSION … UPDATE TO`; the default version when absent. */
  readonly version?: string;
}

/**
 * Declare an extension (`CREATE EXTENSION IF NOT EXISTS`).
 *
 * @example
 * ```ts
 * import { extension } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 *
 * export const vector = extension("vector", { version: "0.8.0" });
 * export const trigram = extension("pg_trgm", { schema: "extensions" });
 * ```
 */
export const extension = (name: string, options?: ExtensionOptions): Extension => ({
  name,
  schema: options?.schema ?? "public",
  version: Option.fromUndefinedOr(options?.version),
});

/** The options {@link domain} takes. */
export interface DomainOptions {
  /** The domain's schema; `public` when absent. */
  readonly schema?: string;
  /** `NOT NULL`; false when absent. */
  readonly notNull?: boolean;
  /** The default, as an SQL expression. */
  readonly default?: string;
  /** Named `CHECK` constraints, as SQL expressions over `VALUE`, in creation order. */
  readonly checks?: Readonly<Record<string, string>>;
}

/**
 * Declare a domain (`CREATE DOMAIN … AS <type>`); `type` is SQL, emitted as written.
 *
 * @example
 * ```ts
 * import { domain } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 *
 * export const email = domain("email", "text", {
 *   notNull: true,
 *   checks: { email_has_at: "position('@' in VALUE) > 1" },
 * });
 * ```
 */
export const domain = (name: string, type: string, options?: DomainOptions): Domain => ({
  schema: options?.schema ?? "public",
  name,
  type,
  isNotNull: options?.notNull ?? false,
  default: Option.fromUndefinedOr(options?.default),
  checks: Array.map(Record.toEntries(options?.checks ?? {}), ([checkName, expression]) => ({
    name: checkName,
    expression,
  })),
});

/** The options {@link compositeType} takes. */
export interface CompositeTypeOptions {
  /** The type's schema; `public` when absent. */
  readonly schema?: string;
}

/**
 * Declare a composite type (`CREATE TYPE … AS (…)`); each attribute's type is
 * SQL, emitted as written, in the record's order.
 *
 * @example
 * ```ts
 * import { compositeType } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 *
 * export const money = compositeType("money_amount", { amount: "numeric(12, 2)", currency: "char(3)" });
 * ```
 */
export const compositeType = (
  name: string,
  attributes: Readonly<Record<string, string>>,
  options?: CompositeTypeOptions,
): CompositeType => ({
  schema: options?.schema ?? "public",
  name,
  attributes: Array.map(Record.toEntries(attributes), ([attribute, type]) => ({
    name: attribute,
    type,
  })),
});

/** The options {@link fn} takes. */
export interface FunctionOptions {
  /** The function's schema; `public` when absent. */
  readonly schema?: string;
  readonly name: string;
  /** The arguments, name to SQL type, in the record's order; none when absent. */
  readonly args?: Readonly<Record<string, string>>;
  /** The return type, as SQL (`trigger` for a trigger function). */
  readonly returns: string;
  /** The language, such as `plpgsql` or `sql`. */
  readonly language: string;
  /** The body, emitted as written inside a dollar quote. */
  readonly body: string;
  /** The volatility; Postgres's default (`VOLATILE`) when absent. */
  readonly volatility?: Volatility;
}

/**
 * Declare a function (`CREATE OR REPLACE FUNCTION`). A changed body, language
 * or volatility is one `CREATE OR REPLACE`; a changed return type or argument
 * name is a drop and a create, and changed argument types are another
 * function, since Postgres keys a function on them.
 *
 * @example
 * ```ts
 * import { fn } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 *
 * export const touchUpdatedAt = fn({
 *   name: "touch_updated_at",
 *   returns: "trigger",
 *   language: "plpgsql",
 *   body: "BEGIN NEW.updated_at := now(); RETURN NEW; END;",
 * });
 * ```
 */
export const fn = (options: FunctionOptions): SqlFunction => ({
  schema: options.schema ?? "public",
  name: options.name,
  args: Array.map(Record.toEntries(options.args ?? {}), ([arg, type]) => ({ name: arg, type })),
  returns: options.returns,
  language: options.language,
  body: options.body,
  volatility: Option.fromUndefinedOr(options.volatility),
});

/** The options {@link trigger} takes. */
export interface TriggerOptions {
  /** The table's name. */
  readonly table: string;
  /** The table's schema, which is the trigger's; `public` when absent. */
  readonly schema?: string;
  readonly name: string;
  readonly timing: TriggerTiming;
  readonly events: Array.NonEmptyReadonlyArray<TriggerEvent>;
  /** `ROW` when absent. */
  readonly forEach?: "ROW" | "STATEMENT";
  /** A `WHEN` condition, as SQL. */
  readonly when?: string;
  /** The trigger function: a declared {@link fn}, or one Postgres or an extension provides (`public` when its schema is absent). */
  readonly fn: { readonly schema?: string; readonly name: string };
}

/**
 * Declare a trigger (`CREATE OR REPLACE TRIGGER`, Postgres 14+). Any change is
 * one `CREATE OR REPLACE`; a changed table or name is a drop and a create.
 *
 * @example
 * ```ts
 * import { fn, trigger } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 *
 * const touchUpdatedAt = fn({
 *   name: "touch_updated_at",
 *   returns: "trigger",
 *   language: "plpgsql",
 *   body: "BEGIN NEW.updated_at := now(); RETURN NEW; END;",
 * });
 *
 * export const articleTouch = trigger({
 *   table: "article",
 *   name: "article_touch_updated_at",
 *   timing: "BEFORE",
 *   events: ["UPDATE"],
 *   fn: touchUpdatedAt,
 * });
 * ```
 */
export const trigger = (options: TriggerOptions): Trigger => ({
  schema: options.schema ?? "public",
  table: options.table,
  name: options.name,
  timing: options.timing,
  events: options.events,
  forEach: options.forEach ?? "ROW",
  when: Option.fromUndefinedOr(options.when),
  function: { schema: options.fn.schema ?? "public", name: options.fn.name },
});

// ── State ───────────────────────────────────────────────────────────────

/**
 * The extras state {@link EXTRAS_STATE_FILE} records: every object that
 * exists after that migration, in declaration order. Version 1 files (before
 * functions and triggers) decode with neither; every file written is version 2.
 */
export const ExtrasState = Schema.Struct({
  version: Schema.Literals([1, 2]),
  extensions: Schema.Array(Extension),
  domains: Schema.Array(Domain),
  compositeTypes: Schema.Array(CompositeType),
  functions: Schema.Array(SqlFunction).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  triggers: Schema.Array(Trigger).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

/** The extras state, as {@link ExtrasState} decodes it. */
export type ExtrasState = typeof ExtrasState.Type;

const ExtrasStateJson = Schema.fromJsonString(ExtrasState);

/** The state before the first extras migration: nothing recorded. */
export const emptyExtrasState: ExtrasState = {
  version: 2,
  extensions: [],
  domains: [],
  compositeTypes: [],
  functions: [],
  triggers: [],
};

/** The declared extras as the state a migration records. */
export const toExtrasState = (extras: Extras): ExtrasState => ({
  version: 2,
  extensions: extras.extensions ?? [],
  domains: extras.domains ?? [],
  compositeTypes: extras.compositeTypes ?? [],
  functions: extras.functions ?? [],
  triggers: extras.triggers ?? [],
});

/** An {@link EXTRAS_STATE_FILE} could not be decoded; `file` is its path. */
export class MalformedExtrasState extends Schema.TaggedError<MalformedExtrasState>()(
  "MalformedExtrasState",
  { file: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `${this.file} is not an extras state file (malformed JSON or an unknown shape); never hand-edit it.`;
  }
}

/** The recorded state: where it was read from, and what it holds. */
export interface RecordedExtras {
  /** The migration directory whose {@link EXTRAS_STATE_FILE} holds it; none before the first extras migration. */
  readonly dir: Option.Option<string>;
  readonly state: ExtrasState;
}

/**
 * The extras state recorded under `migrationsDir`: the {@link EXTRAS_STATE_FILE}
 * of the latest-by-name migration directory that has one, or
 * {@link emptyExtrasState} when none does. A file that doesn't decode fails
 * with {@link MalformedExtrasState}.
 */
export const readExtrasState = Effect.fn("Tooling.readExtrasState")(function* (
  migrationsDir: string,
): Effect.fn.Return<
  RecordedExtras,
  MalformedExtrasState | PlatformError,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = Array.sort(yield* fs.readDirectory(migrationsDir), Order.String).toReversed();
  const dir = yield* Effect.findFirst(names, (name) =>
    fs.exists(path.join(migrationsDir, name, EXTRAS_STATE_FILE)),
  );
  if (Option.isNone(dir)) return { dir, state: emptyExtrasState };
  const file = path.join(migrationsDir, dir.value, EXTRAS_STATE_FILE);
  const state = yield* Schema.decodeEffect(ExtrasStateJson)(yield* fs.readFileString(file)).pipe(
    Effect.mapError((cause) => new MalformedExtrasState({ file, cause })),
  );

  return { dir, state };
});

// ── The plan (pure) ─────────────────────────────────────────────────────

/**
 * The declared extras can't be planned; `issues` holds one report per
 * problem (a duplicate declaration, or a change Postgres can't `ALTER`).
 */
export class ExtrasError extends Schema.TaggedError<ExtrasError>()("ExtrasError", {
  issues: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `The extras can't be migrated (${this.issues.length} issue(s)):\n\n${this.issues.join("\n\n")}`;
  }
}

/** Which side of drizzle-kit's own migration an extras migration runs on. */
export type ExtrasPhase = "before" | "after";

/**
 * The SQL that moves the recorded state to the declared one, split around
 * drizzle-kit's migration, or why it can't. Each list holds one
 * `;`-terminated statement per entry, in apply order.
 */
export interface ExtrasPlan {
  /**
   * Runs before drizzle-kit's migration: creates and alters of extensions,
   * domains and composite types, then drops of triggers and functions.
   */
  readonly before: ReadonlyArray<string>;
  /**
   * Runs after drizzle-kit's migration: creates and replaces of functions,
   * then triggers, then drops of composite types, domains and extensions.
   */
  readonly after: ReadonlyArray<string>;
  /** Problems that block the plan; non-empty means neither list may be applied. */
  readonly issues: ReadonlyArray<string>;
}

/** A kind's statements and the issues that block them. */
interface Planned {
  readonly statements: ReadonlyArray<string>;
  readonly issues: ReadonlyArray<string>;
}

/** A quoted SQL identifier. */
const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** A quoted SQL string literal. */
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const qualified = (object: { readonly schema: string; readonly name: string }): string =>
  `${ident(object.schema)}.${ident(object.name)}`;

const label = (object: { readonly schema: string; readonly name: string }): string =>
  `${object.schema}.${object.name}`;

/** The keys that occur more than once, each reported once. */
const repeatedKeys = <A>(
  items: ReadonlyArray<A>,
  key: (item: A) => string,
): ReadonlyArray<string> =>
  Record.keys(
    Record.filter(
      Array.reduce(items, Record.empty<string, number>(), (acc, item) =>
        Record.set(acc, key(item), (acc[key(item)] ?? 0) + 1),
      ),
      (count) => count > 1,
    ),
  );

const duplicates = <A>(
  kind: string,
  items: ReadonlyArray<A>,
  key: (item: A) => string,
): ReadonlyArray<string> =>
  Array.map(repeatedKeys(items, key), (name) => `${kind} '${name}' is declared more than once.`);

const extensionKey = (each: Extension): string => each.name;

const createExtension = (each: Extension): string =>
  `CREATE EXTENSION IF NOT EXISTS ${ident(each.name)} WITH SCHEMA ${ident(each.schema)}` +
  Option.match(each.version, {
    onNone: () => "",
    onSome: (value) => ` VERSION ${literal(value)}`,
  }) +
  ";";

const alterExtension = (prev: Extension, next: Extension): ReadonlyArray<string> => [
  ...(prev.schema === next.schema
    ? []
    : [`ALTER EXTENSION ${ident(next.name)} SET SCHEMA ${ident(next.schema)};`]),
  // Un-pinning a version changes nothing installed; only a new pin updates.
  ...Option.match(next.version, {
    onNone: () => [],
    onSome: (version) =>
      Equal.equals(prev.version, next.version)
        ? []
        : [`ALTER EXTENSION ${ident(next.name)} UPDATE TO ${literal(version)};`],
  }),
];

const createDomain = (each: Domain): string =>
  `CREATE DOMAIN ${qualified(each)} AS ${each.type}` +
  Option.match(each.default, { onNone: () => "", onSome: (digits) => ` DEFAULT ${digits}` }) +
  (each.isNotNull ? " NOT NULL" : "") +
  each.checks
    .map((check) => ` CONSTRAINT ${ident(check.name)} CHECK (${check.expression})`)
    .join("") +
  ";";

const alterDomain = (prev: Domain, next: Domain): Planned => {
  if (prev.type !== next.type) {
    return {
      statements: [],
      issues: [
        `domain '${label(next)}' changes its base type from \`${prev.type}\` to \`${next.type}\`, ` +
          "which Postgres can't ALTER. Declare a new domain, move the columns to it, then remove the old one; " +
          "or write the change by hand in a recordOnly migration.",
      ],
    };
  }
  const target = `ALTER DOMAIN ${qualified(next)}`;
  const nextChecks = Record.fromEntries(
    Array.map(next.checks, (check) => [check.name, check.expression]),
  );
  const prevChecks = Record.fromEntries(
    Array.map(prev.checks, (check) => [check.name, check.expression]),
  );
  const dropped = prev.checks.filter((check) => nextChecks[check.name] !== check.expression);
  const added = next.checks.filter((check) => prevChecks[check.name] !== check.expression);
  return {
    statements: [
      ...(Equal.equals(prev.default, next.default)
        ? []
        : [
            Option.match(next.default, {
              onNone: () => `${target} DROP DEFAULT;`,
              onSome: (digits) => `${target} SET DEFAULT ${digits};`,
            }),
          ]),
      ...(prev.isNotNull === next.isNotNull
        ? []
        : [`${target} ${next.isNotNull ? "SET" : "DROP"} NOT NULL;`]),
      ...dropped.map((current) => `${target} DROP CONSTRAINT ${ident(current.name)};`),
      ...added.map(
        (current) =>
          `${target} ADD CONSTRAINT ${ident(current.name)} CHECK (${current.expression});`,
      ),
    ],
    issues: [],
  };
};

const createCompositeType = (each: CompositeType): string =>
  `CREATE TYPE ${qualified(each)} AS (` +
  each.attributes.map((attribute) => `${ident(attribute.name)} ${attribute.type}`).join(", ") +
  ");";

const alterCompositeType = (prev: CompositeType, next: CompositeType): ReadonlyArray<string> => {
  const target = `ALTER TYPE ${qualified(next)}`;
  const nextTypes = Record.fromEntries(
    Array.map(next.attributes, (attribute) => [attribute.name, attribute.type]),
  );
  const prevTypes = Record.fromEntries(
    Array.map(prev.attributes, (attribute) => [attribute.name, attribute.type]),
  );
  return [
    ...prev.attributes
      .filter((attribute) => !Record.has(nextTypes, attribute.name))
      .map((attribute) => `${target} DROP ATTRIBUTE ${ident(attribute.name)};`),
    ...next.attributes.flatMap((attribute) =>
      Option.match(Record.get(prevTypes, attribute.name), {
        onNone: () => [`${target} ADD ATTRIBUTE ${ident(attribute.name)} ${attribute.type};`],
        onSome: (type) =>
          type === attribute.type
            ? []
            : [`${target} ALTER ATTRIBUTE ${ident(attribute.name)} TYPE ${attribute.type};`],
      }),
    ),
  ];
};

const functionKey = (each: SqlFunction): string =>
  `${label(each)}(${each.args.map((arg) => arg.type).join(", ")})`;

/** The key of the no-argument function a trigger calls. */
const triggerFunctionKey = (each: Trigger): string => `${label(each.function)}()`;

const triggerKey = (each: Trigger): string => `${each.schema}.${each.table}.${each.name}`;

const triggerLabel = (each: Trigger): string =>
  `trigger '${each.name}' on ${each.schema}.${each.table}`;

/** A dollar-quote tag that doesn't occur in `body`. */
const dollarTag = (body: string, count = 0): string => {
  const tag = count === 0 ? "$body$" : `$body${count}$`;
  return body.includes(tag) ? dollarTag(body, count + 1) : tag;
};

const createFunction = (each: SqlFunction): string => {
  const tag = dollarTag(each.body);
  return (
    `CREATE OR REPLACE FUNCTION ${qualified(each)}(` +
    each.args.map((arg) => `${ident(arg.name)} ${arg.type}`).join(", ") +
    `) RETURNS ${each.returns} LANGUAGE ${each.language}` +
    Option.match(each.volatility, { onNone: () => "", onSome: (value) => ` ${value}` }) +
    ` AS ${tag}${each.body}${tag};`
  );
};

const dropFunction = (each: SqlFunction): string =>
  `DROP FUNCTION ${qualified(each)}(${each.args.map((arg) => arg.type).join(", ")});`;

/** `CREATE OR REPLACE FUNCTION` can't change a return type or an argument name. */
const replaceable = (prev: SqlFunction, next: SqlFunction): boolean =>
  prev.returns === next.returns &&
  Array.makeEquivalence(String.Equivalence)(
    Array.map(prev.args, (arg) => arg.name),
    Array.map(next.args, (arg) => arg.name),
  );

const createTrigger = (each: Trigger): string =>
  `CREATE OR REPLACE TRIGGER ${ident(each.name)} ${each.timing} ${each.events.join(" OR ")}` +
  ` ON ${ident(each.schema)}.${ident(each.table)} FOR EACH ${each.forEach}` +
  Option.match(each.when, { onNone: () => "", onSome: (word) => ` WHEN (${word})` }) +
  ` EXECUTE FUNCTION ${qualified(each.function)}();`;

const dropTrigger = (each: Trigger): string =>
  `DROP TRIGGER ${ident(each.name)} ON ${ident(each.schema)}.${ident(each.table)};`;

/** The keys of `items`, as a record for `R.has`. */
const keysOf = <A>(items: ReadonlyArray<A>, key: (item: A) => string): Record<string, true> =>
  Record.fromEntries(Array.map(items, (item) => [key(item), true as const]));

/** The drops of the `prev` items `kept` lacks, in reverse recorded order. */
const dropsOf = <A>(
  prev: ReadonlyArray<A>,
  kept: ReadonlyArray<A>,
  key: (item: A) => string,
  drop: (item: A) => string,
): ReadonlyArray<string> => {
  const keep = keysOf(kept, key);
  return prev
    .filter((item) => !Record.has(keep, key(item)))
    .toReversed()
    .map(drop);
};

/** One kind's creates and alters (in declared order) and drops (in reverse recorded order). */
interface KindPlan {
  readonly upserts: Planned;
  readonly drops: ReadonlyArray<string>;
}

const planKind = <A>(
  prev: ReadonlyArray<A>,
  next: ReadonlyArray<A>,
  key: (item: A) => string,
  create: (item: A) => string,
  alter: (prev: A, next: A) => Planned,
  drop: (item: A) => string,
): KindPlan => {
  const recorded = Record.fromEntries(Array.map(prev, (item) => [key(item), item]));
  const upserts = next.map((item) =>
    Option.match(Record.get(recorded, key(item)), {
      onNone: (): Planned => ({ statements: [create(item)], issues: [] }),
      onSome: (before) => alter(before, item),
    }),
  );
  return {
    upserts: {
      statements: upserts.flatMap((plan) => plan.statements),
      issues: upserts.flatMap((plan) => plan.issues),
    },
    drops: dropsOf(prev, next, key, drop),
  };
};

const statementsOnly =
  <A>(alter: (prev: A, next: A) => ReadonlyArray<string>) =>
  (prev: A, next: A): Planned => ({ statements: alter(prev, next), issues: [] });

/** Replaced when its create statement differs; `CREATE OR REPLACE` creates and replaces alike. */
const replaceIfChanged =
  <A>(create: (item: A) => string) =>
  (prev: A, next: A): Planned => ({
    statements: create(prev) === create(next) ? [] : [create(next)],
    issues: [],
  });

/** The recorded objects of one kind still declared, then the rest, which the after phase drops. */
const withRemoved = <A>(
  prev: ReadonlyArray<A>,
  next: ReadonlyArray<A>,
  key: (item: A) => string,
): ReadonlyArray<A> => {
  const declared = keysOf(next, key);
  return [...next, ...prev.filter((item) => !Record.has(declared, key(item)))];
};

// ── Rename hints ────────────────────────────────────────────────────────

/**
 * A rename the generator can't infer, the way drizzle-kit's prompt resolves
 * rename-or-recreate. A domain or composite type is named `schema.name`, or
 * bare `name` for `public`; an attribute hint names its type by its new name.
 */
export type ExtrasRename =
  | readonly [kind: "domain" | "compositeType", from: string, to: string]
  | readonly [kind: "attribute", type: string, from: string, to: string];

interface Named {
  readonly schema: string;
  readonly name: string;
}

/** A hint's object name as a {@link label}: bare names are in `public`. */
const labelOf = (name: string): string => (name.includes(".") ? name : `public.${name}`);

/** The recorded objects of one kind renamed to their declared names, and the SQL that renames them. */
interface Renamed<A> {
  readonly items: ReadonlyArray<A>;
  readonly statements: ReadonlyArray<string>;
  readonly issues: ReadonlyArray<string>;
}

/** The reports of the checks that failed, each given as `[failed, report]`. */
const failing = (checks: ReadonlyArray<readonly [boolean, string]>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(checks, ([failed]) => failed),
    ([, report]) => report,
  );

const renameObjects = <A extends Named>(
  kind: "domain" | "composite type",
  keyword: "DOMAIN" | "TYPE",
  prev: ReadonlyArray<A>,
  next: ReadonlyArray<A>,
  hints: ReadonlyArray<readonly [from: string, to: string]>,
): Renamed<A> => {
  const recorded = Record.fromEntries(Array.map(prev, (item) => [label(item), item]));
  const declared = Record.fromEntries(Array.map(next, (item) => [label(item), item]));
  const pairs = Array.map(hints, ([from, to]) => [labelOf(from), labelOf(to)] as const);
  const issues = [
    ...Array.map(
      repeatedKeys(pairs, ([from]) => from),
      (from) => `${kind} '${from}' has more than one rename hint.`,
    ),
    ...Array.map(
      repeatedKeys(pairs, ([, to]) => to),
      (to) => `more than one rename hint targets ${kind} '${to}'.`,
    ),
    ...pairs.flatMap(([from, to]) =>
      failing([
        [
          !Record.has(recorded, from),
          `rename hint ${from} → ${to}: no ${kind} '${from}' is recorded.`,
        ],
        [!Record.has(declared, to), `rename hint ${from} → ${to}: no ${kind} '${to}' is declared.`],
        [
          Record.has(declared, from),
          `rename hint ${from} → ${to}: ${kind} '${from}' is still declared.`,
        ],
        [
          Record.has(recorded, to),
          `rename hint ${from} → ${to}: ${kind} '${to}' is already recorded.`,
        ],
      ]),
    ),
  ];
  if (Array.isReadonlyArrayNonEmpty(issues)) return { items: prev, statements: [], issues };
  const resolved = pairs.flatMap(([from, to]) =>
    Array.fromOption(Option.all([Record.get(recorded, from), Record.get(declared, to)] as const)),
  );
  return {
    items: Array.map(prev, (item) =>
      Option.match(
        Array.findFirst(resolved, ([before]) => before === item),
        {
          onNone: () => item,
          onSome: ([, after]) => ({ ...item, schema: after.schema, name: after.name }),
        },
      ),
    ),
    statements: resolved.flatMap(([before, after]) =>
      Array.filter(
        [
          before.name === after.name
            ? ""
            : `ALTER ${keyword} ${qualified(before)} RENAME TO ${ident(after.name)};`,
          before.schema === after.schema
            ? ""
            : `ALTER ${keyword} ${qualified({ schema: before.schema, name: after.name })} SET SCHEMA ${ident(after.schema)};`,
        ],
        String.isNonEmpty,
      ),
    ),
    issues: [],
  };
};

const renameAttributes = (
  prev: ReadonlyArray<CompositeType>,
  next: ReadonlyArray<CompositeType>,
  hints: ReadonlyArray<readonly [type: string, from: string, to: string]>,
): Renamed<CompositeType> => {
  const recorded = Record.fromEntries(Array.map(prev, (item) => [label(item), item]));
  const declared = Record.fromEntries(Array.map(next, (item) => [label(item), item]));
  const triples = Array.map(hints, ([type, from, to]) => [labelOf(type), from, to] as const);
  const has = (
    types: Readonly<Record<string, CompositeType>>,
    type: string,
    attribute: string,
  ): boolean =>
    Option.exists(Record.get(types, type), (each) =>
      Array.some(each.attributes, (value) => value.name === attribute),
    );
  const issues = [
    ...Array.map(
      repeatedKeys(triples, ([type, from]) => `${type}.${from}`),
      (attribute) => `attribute '${attribute}' has more than one rename hint.`,
    ),
    ...triples.flatMap(([type, from, to]) => {
      const hint = `rename hint ${type}.${from} → ${to}`;
      if (!Record.has(recorded, type) || !Record.has(declared, type)) {
        return [`${hint}: composite type '${type}' must be both recorded and declared.`];
      }
      return failing([
        [!has(recorded, type, from), `${hint}: no attribute '${from}' is recorded.`],
        [!has(declared, type, to), `${hint}: no attribute '${to}' is declared.`],
        [has(declared, type, from), `${hint}: attribute '${from}' is still declared.`],
        [has(recorded, type, to), `${hint}: attribute '${to}' is already recorded.`],
      ]);
    }),
  ];
  if (Array.isReadonlyArrayNonEmpty(issues)) return { items: prev, statements: [], issues };
  const renamed = (type: string, attribute: string): string =>
    Option.match(
      Array.findFirst(triples, ([text, from]) => text === type && from === attribute),
      { onNone: () => attribute, onSome: ([, , to]) => to },
    );
  return {
    items: Array.map(prev, (item) => ({
      ...item,
      attributes: Array.map(item.attributes, (attribute) => ({
        ...attribute,
        name: renamed(label(item), attribute.name),
      })),
    })),
    statements: triples.flatMap(([type, from, to]) =>
      Array.fromOption(
        Option.map(
          Record.get(recorded, type),
          (each) =>
            `ALTER TYPE ${qualified(each)} RENAME ATTRIBUTE ${ident(from)} TO ${ident(to)};`,
        ),
      ),
    ),
    issues: [],
  };
};

/** The `[from, to]` of each domain or composite type hint. */
const objectHints = (
  renames: ReadonlyArray<ExtrasRename>,
  kind: "domain" | "compositeType",
): ReadonlyArray<readonly [string, string]> =>
  renames.flatMap((hint) => (hint[0] === kind ? [[hint[1], hint[2]] as const] : []));

/** The `[type, from, to]` of each attribute hint. */
const attributeHints = (
  renames: ReadonlyArray<ExtrasRename>,
): ReadonlyArray<readonly [string, string, string]> =>
  renames.flatMap((hint) =>
    hint[0] === "attribute" ? [[hint[1], hint[2], hint[3]] as const] : [],
  );

// ── The plan ────────────────────────────────────────────────────────────

/**
 * The state once the before phase ran, from a `prev` whose renames are
 * applied; see {@link intermediateExtrasState}.
 */
const midState = (prev: ExtrasState, next: ExtrasState): ExtrasState => {
  const declaredFunctions = Record.fromEntries(
    Array.map(next.functions, (field) => [functionKey(field), field]),
  );
  const functions = prev.functions.filter((candidate) =>
    Option.exists(Record.get(declaredFunctions, functionKey(candidate)), (declared) =>
      replaceable(candidate, declared),
    ),
  );
  const kept = keysOf(functions, functionKey);
  const dropped = keysOf(
    prev.functions.filter((candidate) => !Record.has(kept, functionKey(candidate))),
    functionKey,
  );
  const declaredTriggers = keysOf(next.triggers, triggerKey);
  return {
    version: 2,
    extensions: withRemoved(prev.extensions, next.extensions, extensionKey),
    domains: withRemoved(prev.domains, next.domains, label),
    compositeTypes: withRemoved(prev.compositeTypes, next.compositeTypes, label),
    functions,
    triggers: prev.triggers.filter(
      (target) =>
        Record.has(declaredTriggers, triggerKey(target)) &&
        !Record.has(dropped, triggerFunctionKey(target)),
    ),
  };
};

/** A trigger whose function is declared here must call one that returns `trigger`. */
const triggerFunctionIssues = (next: ExtrasState): ReadonlyArray<string> => {
  const declared = Record.fromEntries(
    Array.map(next.functions, (field) => [functionKey(field), field]),
  );
  return next.triggers.flatMap((target) =>
    Option.match(Record.get(declared, triggerFunctionKey(target)), {
      onNone: () => [],
      onSome: (field) =>
        field.returns.trim().toLowerCase() === "trigger"
          ? []
          : [
              `${triggerLabel(target)} calls function '${label(field)}', which returns \`${field.returns}\`; a trigger function returns \`trigger\`.`,
            ],
    }),
  );
};

/** A plan whose `issues` are split by whether a hand-written migration can resolve them. */
interface SplitPlan {
  readonly before: ReadonlyArray<string>;
  readonly after: ReadonlyArray<string>;
  /** The state once `before` ran; `prev` when the plan is blocked. */
  readonly mid: ExtrasState;
  /** Duplicate declarations, bad rename hints and bad trigger functions: nothing can be recorded. */
  readonly blocking: ReadonlyArray<string>;
  /** Changes Postgres can't `ALTER`: a recordOnly migration can carry them. */
  readonly refused: ReadonlyArray<string>;
}

const blocked = (prev: ExtrasState, blocking: ReadonlyArray<string>): SplitPlan => ({
  before: [],
  after: [],
  mid: prev,
  blocking,
  refused: [],
});

const planSplit = (
  prev: ExtrasState,
  next: ExtrasState,
  renames: ReadonlyArray<ExtrasRename>,
): SplitPlan => {
  const declarationIssues = [
    ...duplicates("extension", next.extensions, extensionKey),
    ...duplicates("domain", next.domains, label),
    ...duplicates("composite type", next.compositeTypes, label),
    ...duplicates("function", next.functions, functionKey),
    ...duplicates("trigger", next.triggers, triggerKey),
    ...triggerFunctionIssues(next),
  ];
  if (Array.isReadonlyArrayNonEmpty(declarationIssues)) return blocked(prev, declarationIssues);
  const domainRenames = renameObjects(
    "domain",
    "DOMAIN",
    prev.domains,
    next.domains,
    objectHints(renames, "domain"),
  );
  const typeRenames = renameObjects(
    "composite type",
    "TYPE",
    prev.compositeTypes,
    next.compositeTypes,
    objectHints(renames, "compositeType"),
  );
  const attributeRenames = renameAttributes(
    typeRenames.items,
    next.compositeTypes,
    attributeHints(renames),
  );
  const hintIssues = [
    ...domainRenames.issues,
    ...typeRenames.issues,
    ...(Array.isReadonlyArrayNonEmpty(typeRenames.issues) ? [] : attributeRenames.issues),
  ];
  if (Array.isReadonlyArrayNonEmpty(hintIssues)) return blocked(prev, hintIssues);
  const extensions = planKind(
    prev.extensions,
    next.extensions,
    extensionKey,
    createExtension,
    statementsOnly(alterExtension),
    (each) => `DROP EXTENSION IF EXISTS ${ident(each.name)};`,
  );
  const domains = planKind(
    domainRenames.items,
    next.domains,
    label,
    createDomain,
    alterDomain,
    (each) => `DROP DOMAIN ${qualified(each)};`,
  );
  const types = planKind(
    attributeRenames.items,
    next.compositeTypes,
    label,
    createCompositeType,
    statementsOnly(alterCompositeType),
    (each) => `DROP TYPE ${qualified(each)};`,
  );
  const mid = midState(
    { ...prev, domains: domainRenames.items, compositeTypes: attributeRenames.items },
    next,
  );
  // Drops come from prev against mid; creates and replaces from mid against next.
  const functions = planKind(
    mid.functions,
    next.functions,
    functionKey,
    createFunction,
    replaceIfChanged(createFunction),
    dropFunction,
  ).upserts;
  const triggers = planKind(
    mid.triggers,
    next.triggers,
    triggerKey,
    createTrigger,
    replaceIfChanged(createTrigger),
    dropTrigger,
  ).upserts;
  return {
    before: [
      ...extensions.upserts.statements,
      ...domainRenames.statements,
      ...domains.upserts.statements,
      ...typeRenames.statements,
      ...attributeRenames.statements,
      ...types.upserts.statements,
      ...dropsOf(prev.triggers, mid.triggers, triggerKey, dropTrigger),
      ...dropsOf(prev.functions, mid.functions, functionKey, dropFunction),
    ],
    after: [
      ...functions.statements,
      ...triggers.statements,
      ...types.drops,
      ...domains.drops,
      ...extensions.drops,
    ],
    mid,
    blocking: [],
    refused: [...extensions.upserts.issues, ...domains.upserts.issues, ...types.upserts.issues],
  };
};

/**
 * The SQL that moves the database from `prev` to `next`, split around
 * drizzle-kit's migration (see {@link ExtrasPlan}). A recorded domain or
 * composite type (or an attribute) that `renames` names is renamed in place
 * in the before phase, ahead of its kind's alters, instead of dropped and
 * re-created. Pure; a non-empty `issues` blocks the plan.
 *
 * @example
 * ```ts
 * import { domain, emptyExtrasState, planExtras, toExtrasState } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 *
 * const prev = toExtrasState({ domains: [domain("mail", "text")] });
 * const next = toExtrasState({ domains: [domain("email", "text")] });
 * const plan = planExtras(prev, next, [["domain", "mail", "email"]]);
 * // plan.before: ['ALTER DOMAIN "public"."mail" RENAME TO "email";']
 * console.log(plan.before, planExtras(emptyExtrasState, next).before);
 * ```
 */
export const planExtras = (
  prev: ExtrasState,
  next: ExtrasState,
  renames: ReadonlyArray<ExtrasRename> = [],
): ExtrasPlan => {
  const plan = planSplit(prev, next, renames);
  return { before: plan.before, after: plan.after, issues: [...plan.blocking, ...plan.refused] };
};

/**
 * The state between the two phases: what exists once the
 * {@link ExtrasPlan.before} statements ran, and what the before-phase
 * migration records. Extensions, domains and composite types are the declared
 * ones plus the removed ones the after phase drops; functions and triggers are
 * the recorded ones the before phase didn't drop (a function that is removed
 * or can't be replaced in place, and every trigger that calls one). `prev`
 * when the plan is blocked.
 */
export const intermediateExtrasState = (
  prev: ExtrasState,
  next: ExtrasState,
  renames: ReadonlyArray<ExtrasRename> = [],
): ExtrasState => planSplit(prev, next, renames).mid;

/** The extras plan as the contents of a `migration.sql`, statements split by `--> statement-breakpoint`. */
export const renderExtrasMigration = (statements: ReadonlyArray<string>): string =>
  "-- Generated by generateExtrasMigration (@thomasfosterau/effect-drizzle-ext-pg/Tooling): " +
  `change the extras declarations, not this file. ${EXTRAS_STATE_FILE} records the state after it.\n` +
  statements.join(BREAKPOINT) +
  "\n";

// ── drizzle-kit ─────────────────────────────────────────────────────────

/** `drizzle-kit generate` failed; `output` is what it printed, or how it exited. */
export class DrizzleKitError extends Schema.TaggedError<DrizzleKitError>()("DrizzleKitError", {
  output: Schema.String,
}) {
  override get message(): string {
    return `drizzle-kit generate failed:\n${this.output}`;
  }
}

const GenerateOk = Schema.fromJsonString(
  Schema.Struct({ status: Schema.Literal("ok"), migration_path: Schema.String }),
);

/** How drizzle-kit finds the schema and the migrations directory. */
export type DrizzleKitTarget =
  /** A `drizzle.config.ts` (relative to `cwd`), whose `out` must be the `migrationsDir`. */
  | { readonly config: string }
  /** A schema path drizzle-kit loads (relative to `cwd`), with `out` set to the `migrationsDir`. */
  | { readonly schema: string };

/** How drizzle-kit is run: the inputs every generator here shares. */
export interface DrizzleKitOptions {
  /** The drizzle-kit migrations directory. */
  readonly migrationsDir: string;
  /** How drizzle-kit is configured. */
  readonly drizzleKit: DrizzleKitTarget;
  /** The command that runs drizzle-kit; `["drizzle-kit"]` (resolved on `PATH`) when absent. */
  readonly command?: Array.NonEmptyReadonlyArray<string>;
  /** The directory drizzle-kit runs in; the process's own when absent. */
  readonly cwd?: string;
}

/** The one-off choices a before-phase migration takes. */
export interface BeforePhaseOptions {
  /**
   * Renames to apply in place of a drop and a create, e.g.
   * `[["domain", "old", "new"], ["attribute", "money", "currency", "code"]]`.
   * They are used once, for this migration: leave them out afterwards. The
   * after phase ignores them.
   */
  readonly renames?: ReadonlyArray<ExtrasRename>;
  /**
   * Record the phase's state without generating SQL: the migration's
   * `migration.sql` is left for you to write, for a change the generator
   * refuses (a domain's base type). It still fails on duplicate declarations
   * and bad rename hints.
   */
  readonly recordOnly?: boolean;
}

/** The inputs {@link generateExtrasMigration} takes. */
export interface GenerateExtrasOptions extends DrizzleKitOptions, BeforePhaseOptions {
  /** The declared extras. */
  readonly extras: Extras;
  /** Which side of drizzle-kit's migration this one runs on. */
  readonly phase: ExtrasPhase;
  /** The migration's slug, drizzle-kit's `--name`. */
  readonly name: string;
}

/** The migration {@link generateExtrasMigration} wrote. */
export interface GeneratedExtrasMigration {
  /** The migration directory drizzle-kit created. */
  readonly dir: string;
  /** The generated statements; empty for a `recordOnly` migration, whose SQL is hand-written. */
  readonly statements: ReadonlyArray<string>;
  /** Whether `migration.sql` awaits hand-written SQL. */
  readonly recordOnly: boolean;
}

/** A comment block, one `-- ` line per line of `text`. */
const commented = (text: string): string =>
  text
    .split("\n")
    .map((line) => `-- ${line}`.trimEnd())
    .join("\n");

/**
 * The placeholder `migration.sql` of a `recordOnly` migration: what to write,
 * and, as comments, what the generator refused and what it would have run.
 */
export const renderRecordOnlyMigration = (plan: {
  readonly statements: ReadonlyArray<string>;
  readonly issues: ReadonlyArray<string>;
}): string =>
  [
    `-- Hand-written extras migration. ${EXTRAS_STATE_FILE} beside it records the state after it;`,
    "-- write the SQL that moves the database there below, with `--> statement-breakpoint`",
    "-- between statements.",
    ...(Array.isReadonlyArrayNonEmpty(plan.issues)
      ? ["--", "-- The generator refused:", ...plan.issues.map(commented)]
      : []),
    ...(Array.isReadonlyArrayNonEmpty(plan.statements)
      ? ["--", "-- What it would have generated otherwise:", ...plan.statements.map(commented)]
      : []),
    "",
  ].join("\n");

/** drizzle-kit's folder-name timestamp (`YYYYMMDDHHMMSS`, UTC), in milliseconds. */
const folderTime = (name: string): Option.Option<number> =>
  Option.fromNullishOr(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(name)).pipe(
    Option.flatMap(([, text, mo, digits, h, mi, sec]) =>
      DateTime.make(`${text}-${mo}-${digits}T${h}:${mi}:${sec}Z`),
    ),
    Option.map(DateTime.toEpochMillis),
  );

/**
 * Wait until drizzle-kit's next folder name (stamped to the second) sorts
 * after every existing one: two generates in the same second would otherwise
 * order by slug.
 */
const awaitFreshFolderTime = Effect.fn("Tooling.awaitFreshFolderTime")(function* (
  migrationsDir: string,
): Effect.fn.Return<void, PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const names = (yield* fs.exists(migrationsDir)) ? yield* fs.readDirectory(migrationsDir) : [];
  const latest = Array.reduce(Array.getSomes(Array.map(names, folderTime)), 0, Math.max);
  const now = yield* Clock.currentTimeMillis;
  if (now < latest + 1000) yield* Effect.sleep(Duration.millis(latest + 1000 - now));
});

/** The arguments that point drizzle-kit at the schema and the migrations directory. */
const targetArgs = (options: DrizzleKitOptions): ReadonlyArray<string> =>
  "config" in options.drizzleKit
    ? ["--config", options.drizzleKit.config]
    : [
        "--dialect",
        "postgresql",
        "--schema",
        options.drizzleKit.schema,
        "--out",
        options.migrationsDir,
      ];

const drizzleKitCommand = (
  options: DrizzleKitOptions,
  args: ReadonlyArray<string>,
  io: ChildProcess.CommandOptions = {},
) => {
  const [bin, ...prefix] = options.command ?? ["drizzle-kit"];
  return ChildProcess.make(
    bin,
    [...prefix, "generate", ...args, ...targetArgs(options)],
    options.cwd === undefined ? io : { ...io, cwd: options.cwd },
  );
};

/** The migrations directory, resolved against `cwd`. */
const resolvedMigrationsDir = (options: DrizzleKitOptions, path: Path.Path): string =>
  path.resolve(options.cwd ?? path.resolve("."), options.migrationsDir);

const runDrizzleKitCustom = Effect.fn("Tooling.runDrizzleKitCustom")(function* (
  options: DrizzleKitOptions,
  name: string,
): Effect.fn.Return<
  string,
  DrizzleKitError | PlatformError,
  ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const spawner = yield* ChildProcessSpawner;
  const path = yield* Path.Path;
  yield* awaitFreshFolderTime(resolvedMigrationsDir(options, path));
  const output = yield* spawner.string(
    drizzleKitCommand(options, ["--custom", "--name", name, "--output", "json"]),
    { includeStderr: false },
  );
  // `--output json` prints one JSON envelope line, last.
  const envelope = Option.getOrElse(
    Array.findLast(output.split("\n"), (line) => String.isNonEmpty(line.trim())),
    () => "",
  );
  const migrationPath = yield* Schema.decodeEffect(GenerateOk)(envelope).pipe(
    Effect.map((ok) => ok.migration_path),
    Effect.mapError(() => new DrizzleKitError({ output })),
  );
  const dir = path.dirname(path.resolve(options.cwd ?? path.resolve("."), migrationPath));
  if (path.dirname(dir) !== resolvedMigrationsDir(options, path)) {
    return yield* new DrizzleKitError({
      output: `drizzle-kit wrote ${migrationPath}, outside the migrations directory ${options.migrationsDir}; its config's \`out\` must be that directory.`,
    });
  }

  return dir;
});

/**
 * Plan the declared extras against the recorded state and, when the `phase`
 * has statements, write them as a new drizzle-kit custom migration with its
 * {@link EXTRAS_STATE_FILE}: the `before` phase records the
 * {@link intermediateExtrasState}, the `after` phase the declared state.
 * Succeeds with `Option.none()` when the phase has nothing to migrate (and
 * writes nothing); fails with {@link ExtrasError} when the plan has issues
 * (or the `after` phase runs while the `before` one is still pending), or
 * {@link DrizzleKitError} when drizzle-kit doesn't create the directory (or
 * creates it outside `migrationsDir`). In the before phase, `renames` turns a
 * drop plus a create into a rename, and `recordOnly` writes the state with a
 * `migration.sql` for you to fill in, for a change it refuses.
 * {@link generateMigrations} runs both phases around drizzle-kit's own
 * migration.
 *
 * @example
 * ```ts
 * // One phase on its own, run with `NodeRuntime.runMain`.
 * import * as NodeServices from "@effect/platform-node/NodeServices";
 * import { domain, extension, generateExtrasMigration } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 * import * as Effect from "effect/Effect";
 *
 * export const program = generateExtrasMigration({
 *   extras: {
 *     extensions: [extension("citext")],
 *     domains: [domain("email", "citext", { notNull: true })],
 *   },
 *   phase: "before",
 *   migrationsDir: "packages/database/migrations",
 *   name: "email-domain",
 *   drizzleKit: { config: "packages/database/drizzle.config.ts" },
 * }).pipe(Effect.provide(NodeServices.layer));
 * ```
 */
export const generateExtrasMigration = Effect.fn("Tooling.generateExtrasMigration")(function* (
  options: GenerateExtrasOptions,
): Effect.fn.Return<
  Option.Option<GeneratedExtrasMigration>,
  ExtrasError | MalformedExtrasState | DrizzleKitError | PlatformError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { state } = yield* readExtrasState(resolvedMigrationsDir(options, path));
  const declared = toExtrasState(options.extras);
  const before = options.phase === "before";
  const recordOnly = before && (options.recordOnly ?? false);
  const plan = planSplit(state, declared, before ? (options.renames ?? []) : []);
  const issues = recordOnly ? plan.blocking : [...plan.blocking, ...plan.refused];
  if (Array.isReadonlyArrayNonEmpty(issues)) return yield* new ExtrasError({ issues });
  if (!before && Array.isReadonlyArrayNonEmpty(plan.before)) {
    return yield* new ExtrasError({
      issues: [
        `The before-phase extras migration is pending (${plan.before.length} statement(s)); generate it, then drizzle-kit's, before the after phase.`,
      ],
    });
  }
  const statements = before ? plan.before : plan.after;
  const refused = before ? plan.refused : [];
  if (!Array.isReadonlyArrayNonEmpty(statements) && !Array.isReadonlyArrayNonEmpty(refused)) {
    return Option.none();
  }
  const dir = yield* runDrizzleKitCustom(options, options.name);
  yield* fs.writeFileString(
    path.join(dir, "migration.sql"),
    recordOnly
      ? renderRecordOnlyMigration({ statements, issues: refused })
      : renderExtrasMigration(statements),
  );
  yield* fs.writeFileString(
    path.join(dir, EXTRAS_STATE_FILE),
    `${yield* Schema.encodeEffect(Schema.fromJsonString(ExtrasState, { space: 2 }))(before ? plan.mid : declared).pipe(Effect.orDie)}\n`,
  );

  return Option.some({ dir, statements: recordOnly ? [] : statements, recordOnly });
});

/** The inputs {@link generateMigrations} takes. */
export interface GenerateMigrationsOptions extends DrizzleKitOptions, BeforePhaseOptions {
  /** The declared extras. */
  readonly extras: Extras;
  /**
   * The slug of drizzle-kit's migration (its own random name when absent);
   * the extras migrations are `<name>-extras-before` and `<name>-extras-after`
   * (`extras-before` and `extras-after` when absent).
   */
  readonly name?: string;
}

/** The migrations {@link generateMigrations} wrote, by phase; none where there was nothing to migrate. */
export interface GeneratedMigrations {
  readonly before: Option.Option<GeneratedExtrasMigration>;
  readonly after: Option.Option<GeneratedExtrasMigration>;
}

/**
 * Generate the whole change: the `before` extras migration, then
 * drizzle-kit's own (`drizzle-kit generate`, with the terminal attached so its
 * rename prompts work), then the `after` extras migration. `renames` and
 * `recordOnly` apply to the before phase. Fails as
 * {@link generateExtrasMigration} does, and with {@link DrizzleKitError} when
 * drizzle-kit exits non-zero; the extras plan is checked before anything is
 * written.
 *
 * @example
 * ```ts
 * import * as NodeServices from "@effect/platform-node/NodeServices";
 * import { fn, generateMigrations, trigger } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 * import * as Effect from "effect/Effect";
 *
 * const touch = fn({
 *   name: "touch_updated_at",
 *   returns: "trigger",
 *   language: "plpgsql",
 *   body: "BEGIN NEW.updated_at := now(); RETURN NEW; END;",
 * });
 *
 * export const program = generateMigrations({
 *   extras: {
 *     functions: [touch],
 *     triggers: [trigger({ table: "article", name: "article_touch", timing: "BEFORE", events: ["UPDATE"], fn: touch })],
 *   },
 *   name: "article-touch",
 *   migrationsDir: "packages/database/migrations",
 *   drizzleKit: { config: "packages/database/drizzle.config.ts" },
 * }).pipe(Effect.provide(NodeServices.layer));
 * ```
 */
export const generateMigrations = Effect.fn("Tooling.generateMigrations")(function* (
  options: GenerateMigrationsOptions,
): Effect.fn.Return<
  GeneratedMigrations,
  ExtrasError | MalformedExtrasState | DrizzleKitError | PlatformError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner
> {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const { state } = yield* readExtrasState(resolvedMigrationsDir(options, path));
  const plan = planSplit(state, toExtrasState(options.extras), options.renames ?? []);
  const issues = options.recordOnly ? plan.blocking : [...plan.blocking, ...plan.refused];
  if (Array.isReadonlyArrayNonEmpty(issues)) return yield* new ExtrasError({ issues });
  const slug = (phase: ExtrasPhase): string =>
    options.name === undefined ? `extras-${phase}` : `${options.name}-extras-${phase}`;
  const before = yield* generateExtrasMigration({
    ...options,
    phase: "before",
    name: slug("before"),
  });
  yield* awaitFreshFolderTime(resolvedMigrationsDir(options, path));
  const exitCode = yield* spawner.exitCode(
    drizzleKitCommand(options, options.name === undefined ? [] : ["--name", options.name], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  if (exitCode !== 0) {
    return yield* new DrizzleKitError({ output: `drizzle-kit generate exited with ${exitCode}.` });
  }
  const after = yield* generateExtrasMigration({ ...options, phase: "after", name: slug("after") });

  return { before, after };
});

// ── The gate ────────────────────────────────────────────────────────────

/** The declared extras differ from the recorded state; `statements` is what a new migration would run. */
export class ExtrasDriftError extends Schema.TaggedError<ExtrasDriftError>()("ExtrasDriftError", {
  recordedIn: Schema.Option(Schema.String),
  statements: Schema.Array(Schema.String),
}) {
  override get message(): string {
    const where = Option.match(this.recordedIn, {
      onNone: () => "nothing recorded yet",
      onSome: (dir) => `${dir}/${EXTRAS_STATE_FILE}`,
    });
    return (
      `Extras drift detected against the recorded state (${where}): ` +
      `${this.statements.length} statement(s) would be generated:\n\n` +
      this.statements.map((statement) => `  ${statement}`).join("\n") +
      "\n\nFix: run generateMigrations and commit what it writes " +
      "(with renames for a renamed domain, type or attribute, or recordOnly for a change it refuses)."
    );
  }
}

/** The inputs {@link checkExtrasDrift} takes. */
export interface ExtrasDriftOptions {
  /** The declared extras. */
  readonly extras: Extras;
  /** The committed drizzle-kit migrations directory. */
  readonly migrationsDir: string;
}

/**
 * Fail with {@link ExtrasDriftError} when the declared extras differ from the
 * state recorded under `migrationsDir`, or with {@link ExtrasError} when they
 * can't be planned at all. Succeeds with the recorded directory. Needs no
 * database and no drizzle-kit.
 *
 * @example
 * ```ts
 * import * as NodeServices from "@effect/platform-node/NodeServices";
 * import { checkExtrasDrift, extension } from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
 * import * as Effect from "effect/Effect";
 *
 * export const program = checkExtrasDrift({
 *   extras: { extensions: [extension("vector")] },
 *   migrationsDir: "packages/database/migrations",
 * }).pipe(Effect.provide(NodeServices.layer));
 * ```
 */
export const checkExtrasDrift = Effect.fn("Tooling.checkExtrasDrift")(function* (
  options: ExtrasDriftOptions,
): Effect.fn.Return<
  Option.Option<string>,
  ExtrasDriftError | ExtrasError | MalformedExtrasState | PlatformError,
  FileSystem.FileSystem | Path.Path
> {
  const recorded = yield* readExtrasState(options.migrationsDir);
  const plan = planExtras(recorded.state, toExtrasState(options.extras));
  if (Array.isReadonlyArrayNonEmpty(plan.issues)) {
    return yield* new ExtrasError({ issues: plan.issues });
  }
  const statements = [...plan.before, ...plan.after];
  if (Array.isReadonlyArrayNonEmpty(statements)) {
    return yield* new ExtrasDriftError({ recordedIn: recorded.dir, statements });
  }

  return recorded.dir;
});
