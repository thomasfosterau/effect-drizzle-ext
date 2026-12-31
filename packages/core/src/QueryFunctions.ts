/**
 * Context-bound query functions: a Drizzle handle's query surface as free
 * functions returning deferred queries, replayed onto `CurrentTransaction` or
 * `Database` when yielded. See the
 * [guide](https://github.com/thomasfosterau/effect-drizzle-ext/blob/trunk/docs/core/query-functions.md).
 *
 * @module QueryFunctions
 */

import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Effectable from "effect/Effectable";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { DatabaseServices, ReadSurface } from "./Database.ts";

/**
 * A deferred query was used for something only a real builder can do: render
 * its SQL (`toSQL`, `getSQL`), become a subquery (`as`), or replay to a value
 * that is not an Effect.
 *
 * **Thrown** when the member is read (`toSQL`, `getSQL`, `as` after the first
 * call in the chain), because that is a programming error at the call site
 * with no runtime to fail in yet; **a defect** (`Effect.die`) when a replayed
 * chain ends in something that is not an Effect, since only yielding reveals
 * it. Neither is a typed failure: no input makes a correct program raise one.
 * Build a subquery or a CTE with Drizzle's standalone `QueryBuilder` (or the
 * handle itself) instead.
 */
export class DeferredQueryError extends Schema.TaggedError<DeferredQueryError>()(
  "DeferredQueryError",
  { message: Schema.String },
) {}

/** One recorded interaction: a member read, or a call of the value read last. */
type Step = Data.TaggedEnum<{
  Get: { readonly key: string };
  Call: { readonly args: ReadonlyArray<unknown> };
}>;
const Step = Data.taggedEnum<Step>();

/**
 * Members a deferred query refuses once the chain has been called: each one
 * hands back SQL or a subquery synchronously, which needs a real builder, and
 * a deferred one has no handle until it is yielded.
 */
const SYNCHRONOUS_MEMBERS: ReadonlyArray<string> = ["toSQL", "getSQL", "as"];

/**
 * Where a replay has got to: the value the chain has reached and the object
 * it was read from (a call's `this`), or why the chain broke.
 */
type Replay = Data.TaggedEnum<{
  At: { readonly value: unknown; readonly receiver: unknown };
  Broken: { readonly reason: string };
}>;
const Replay = Data.taggedEnum<Replay>();

/** A member of a handle, called with the object it was read from as `this`. */
type Method = (this: unknown, ...args: ReadonlyArray<unknown>) => unknown;

/** Narrows a replayed member to something callable. */
const isMethod = (value: unknown): value is Method => Predicate.isFunction(value);

/** Renders a recorded chain for an error message: `select(…).from(…)`. */
const renderChain = (steps: ReadonlyArray<Step>): string =>
  Array.reduce(steps, "", (path, step) =>
    Step.$match(step, {
      Get: ({ key }) => (path === "" ? key : `${path}.${key}`),
      Call: () => `${path}(…)`,
    }),
  );

/** One step of a replay: read the member, or call the value read last. */
const advance = (steps: ReadonlyArray<Step>) => (state: Replay, step: Step, index: number) =>
  Replay.$match(state, {
    Broken: () => state,
    At: ({ value, receiver }) =>
      Step.$match(step, {
        Get: ({ key }) =>
          Predicate.hasProperty(value, key)
            ? Replay.At({ value: value[key], receiver: value })
            : Replay.Broken({
                reason: `${renderChain(Array.take(steps, index + 1))} is not a member of the handle`,
              }),
        Call: ({ args }) =>
          isMethod(value)
            ? Replay.At({ value: value.call(receiver, ...args), receiver: undefined })
            : Replay.Broken({
                reason: `${renderChain(Array.take(steps, index))} is not a function on the handle`,
              }),
      }),
  });

/**
 * Replays a recorded chain against a real handle. A call keeps the object its
 * function was read from as `this`, which is what every Drizzle builder method
 * expects.
 */
const replay = <Handle>(handle: Handle, steps: ReadonlyArray<Step>): Replay =>
  Array.reduce(steps, Replay.At({ value: handle, receiver: undefined }), advance(steps));

/** The recording behind each deferred query, keyed by the proxy a caller holds. */
const recordings = new WeakMap<object, ReadonlyArray<Step>>();

/**
 * The one target every deferred query proxies: a function, so a proxy over it
 * is callable. It holds no state; each proxy's handler carries its own
 * recording and its factory's Effect prototype.
 */
const TARGET = (): undefined => undefined;

/**
 * Builds the recorder for one factory: a function from a recorded chain to the
 * deferred-query proxy for it.
 *
 * The proxy answers as an instance of `proto`, the factory's Effect prototype
 * (so it is yieldable, `pipe` is Effect's, and `Effect.isEffect` holds):
 * symbol keys, Effect's own `~`-prefixed keys and anything `proto` has
 * resolve there, and every other key is a recorded member read. `then` reads
 * as absent, so nothing mistakes a deferred query for a promise.
 */
const makeRecorder = <Proto extends object>(proto: Proto) => {
  const record = (steps: ReadonlyArray<Step>): typeof TARGET => {
    const called = Array.some(steps, Step.$is("Call"));
    const proxy = new Proxy(TARGET, {
      getPrototypeOf: () => proto,
      has: (_target, key) => key in proto,
      get: (_target, key) => {
        if (Predicate.isSymbol(key) || key.startsWith("~") || key in proto) {
          return Predicate.hasProperty(proto, key) ? proto[key] : undefined;
        }
        if (key === "then") return undefined;
        if (called && Array.contains(SYNCHRONOUS_MEMBERS, key)) {
          throw new DeferredQueryError({
            message: `${renderChain(steps)}.${key} needs a real builder; a deferred query has no handle until it is yielded. Build subqueries and SQL with Drizzle's QueryBuilder or the handle itself.`,
          });
        }
        return record([...steps, Step.Get({ key })]);
      },
      apply: (_target, _this, args: ReadonlyArray<unknown>) =>
        record([...steps, Step.Call({ args })]),
    });
    recordings.set(proxy, steps);
    return proxy;
  };
  return record;
};

/** A query as {@link QueryFunctionsOptions.mapQuery} sees it, its types erased. */
type AnyQuery = Effect.Effect<unknown, unknown, unknown>;

/** The default {@link QueryFunctionsOptions.mapQuery}: runs the query as built. */
const identityQuery = (query: AnyQuery): AnyQuery => query;

/** What a binding can add around every query {@link makeQueryFunctions} runs. */
export interface QueryFunctionsOptions {
  /**
   * Wraps the real query a deferred one replays to, just before it runs —
   * the pg binding classifies the driver's failures here (core's
   * `./Errors` `classifyErrors`).
   *
   * Its types are erased, as the surface's are: the binding's `Surface`
   * type is what states the result, so a `mapQuery` that changes the error
   * channel needs a `Surface` that says so. It runs inside the query's
   * Effect, so it sees the same context.
   */
  readonly mapQuery?: (query: AnyQuery) => AnyQuery;
}

/**
 * Builds the context-bound query functions over one application's database
 * services: `select`, `insert`, `update`, `delete`, `query`, `execute` and the
 * rest of whatever surface the binding names, each finding its handle in the
 * Effect context.
 *
 * Curried in two stages for the same reason {@link makeDatabaseServices} is:
 * the first call fixes the static surface (`Surface`, which a binding writes
 * once — for `@effect/sql-pg`, `PgQueryFunctions<Relations, Key>` from
 * `@thomasfosterau/effect-drizzle-ext-pg`, which `makePgDatabase` already
 * applies as its `queries`), the second takes the services. Nothing checks
 * `Surface` against the handles at runtime: every member read is recorded, so
 * a member the handle lacks surfaces as a `DeferredQueryError` defect when the
 * query is yielded. That is why a binding, not an application, names it.
 *
 * Every query yielded through these functions requires the database key
 * (`Key`) and runs on the open `CurrentTransaction` when there is one, or the
 * `Database` client otherwise; see the module comment for why that is not a
 * join-if-present transaction. A deferred query is only for running: one
 * can't render SQL (`toSQL`) or become a subquery (`as`), and doing so throws
 * a `DeferredQueryError`. `options.mapQuery`, when given, wraps every real
 * query before it runs (see {@link QueryFunctionsOptions}).
 *
 * @example
 * ```ts
 * import { makeDatabaseServices } from "@thomasfosterau/effect-drizzle-ext/Database";
 * import { makeQueryFunctions } from "@thomasfosterau/effect-drizzle-ext/QueryFunctions";
 * import * as Effect from "effect/Effect";
 *
 * // A stand-in handle: any Effect-native driver's database fits.
 * interface Handle {
 *   readonly select: () => { readonly from: (table: string) => Effect.Effect<string> };
 *   readonly selectDistinct: unknown;
 *   readonly selectDistinctOn: unknown;
 *   readonly with: unknown;
 *   readonly $count: unknown;
 *   readonly transaction: <A, E, R>(f: (tx: Handle) => Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
 * }
 * const handle: Handle = {
 *   select: () => ({ from: (table) => Effect.succeed(`rows of ${table}`) }),
 *   selectDistinct: undefined,
 *   selectDistinctOn: undefined,
 *   with: undefined,
 *   $count: undefined,
 *   transaction: (f) => f(handle),
 * };
 *
 * const services = makeDatabaseServices<Handle, Handle>()({ key: "Database" });
 * interface Surface {
 *   readonly select: () => {
 *     readonly from: (table: string) => Effect.Effect<string, never, "Database">;
 *   };
 * }
 * const { select } = makeQueryFunctions<Surface>()(services);
 *
 * const program = select().from("users").pipe(Effect.provideService(services.Database, handle));
 * console.log(Effect.runSync(program)); // "rows of users"
 * ```
 */
export const makeQueryFunctions =
  <Surface extends object>() =>
  <Db, Tx extends ReadSurface, Key extends string>(
    services: Pick<DatabaseServices<Db, Tx, Key>, "Database" | "CurrentTransaction">,
    options?: QueryFunctionsOptions,
  ): Surface => {
    const mapQuery = options?.mapQuery ?? identityQuery;
    const resolve: Effect.Effect<Db | Tx, never, Key> = Effect.flatMap(
      Effect.serviceOption(services.CurrentTransaction),
      (open) =>
        Option.isSome(open)
          ? Effect.succeed<Db | Tx>(open.value)
          : Effect.map(services.Database, (db): Db | Tx => db),
    );
    const proto = Effectable.Prototype<Effect.Effect<unknown, unknown, unknown>>({
      label: "DeferredQuery",
      evaluate() {
        const steps = recordings.get(this) ?? [];
        return Effect.flatMap(resolve, (handle) =>
          Replay.$match(replay(handle, steps), {
            Broken: ({ reason }) => Effect.die(new DeferredQueryError({ message: reason })),
            At: ({ value }) =>
              Effect.isEffect(value)
                ? mapQuery(value)
                : Effect.die(
                    new DeferredQueryError({
                      message: `${renderChain(steps)} did not build a query: the handle returned a value that is not an Effect`,
                    }),
                  ),
          }),
        );
      },
    });
    // SAFETY: the proxy answers every member read with a recorder, so it has
    // whatever shape `Surface` names; the binding that names `Surface` is what
    // ties it to the handles' real query surface (see the doc comment).
    return makeRecorder(proto)([]) as Surface;
  };
