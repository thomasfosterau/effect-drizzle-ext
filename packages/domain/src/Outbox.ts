/**
 * The kernel's `Outbox` port over effect-drizzle-ext-pg's outbox table: each
 * accepted command's events are appended in the transaction that saved it.
 *
 * @module Outbox
 */
import type { Entry } from "@thomasfosterau/effect-domain/Outbox";
import { Outbox } from "@thomasfosterau/effect-domain/Outbox";
import type * as PgOutbox from "@thomasfosterau/effect-drizzle-ext-pg/Outbox";
import * as Array from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { currentTransaction, fromDriverError } from "./Transaction.ts";

/**
 * The part of an outbox this module uses: `makeOutbox({ table,
 * CurrentTransaction })` from `@thomasfosterau/effect-drizzle-ext-pg/Outbox`.
 */
export type Appender<E, I> = Pick<PgOutbox.Outbox<E, I>, "append">;

/**
 * The stream an entry's events are recorded under: `<aggregate>:<id>`, so one
 * aggregate instance is one stream and the drain's dedupe key is
 * `(stream, version, index)`.
 */
export const streamOf = (entry: Pick<Entry, "aggregate" | "id">): string =>
  `${entry.aggregate}:${entry.id}`;

/**
 * The rows for one outbox entry, its events in order.
 */
export const rowsOf = (entry: Entry): ReadonlyArray<PgOutbox.OutboxEvent> =>
  Array.map(entry.events, (event, eventIndex) => ({
    stream: streamOf(entry),
    streamVersion: entry.version,
    eventIndex,
    type: event._tag,
    payload: event.payload,
  }));

/**
 * `Outbox` over `outbox.append`, on the open `CurrentTransaction`
 * (`AGG-002`). A driver failure is `TransientFailure` when a retry may
 * succeed, a defect otherwise; called outside a transaction, it dies.
 */
export const layer = <E, I>(options: {
  readonly outbox: Appender<E, I>;
  readonly CurrentTransaction: Context.Key<I, unknown>;
}): Layer.Layer<Outbox> => {
  const { outbox, CurrentTransaction } = options;
  return Layer.succeed(
    Outbox,
    Outbox.of({
      record: (entry: Entry) =>
        outbox
          .append(rowsOf(entry))
          .pipe(
            Effect.provideServiceEffect(
              CurrentTransaction,
              currentTransaction(CurrentTransaction, "Outbox"),
            ),
            Effect.catch(fromDriverError),
            Effect.withSpan("Outbox.record"),
          ),
    }),
  );
};
