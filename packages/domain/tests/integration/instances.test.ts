/**
 * `InstanceRepository` against PostgreSQL, through the kernel's
 * `Aggregate.execute`: the `Work` aggregate on the tree `OntologyTree`
 * derives, with open statements in the document table, a refinement to `Book`
 * as one chain move, a stale head ending in `VersionConflict`, a named
 * constraint in the aggregate's rejection, and stored state the current
 * schemas no longer decode failing `StoredStateInvalid`.
 *
 * @module packages/domain/tests/integration/instances
 */

import { makeVersionChain } from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import { makeDocumentStore } from "@thomasfosterau/effect-drizzle-ext-pg/Documents";
import { makeOutbox } from "@thomasfosterau/effect-drizzle-ext-pg/Outbox";
import { makePgDatabase } from "@thomasfosterau/effect-drizzle-ext-pg/PgDatabase";
import {
  makeTestTransaction,
  testDatabaseLayer,
} from "@thomasfosterau/effect-drizzle-ext-pg/Testing";
import {
  Aggregate,
  Decision,
  OpenStatement,
  Tenancy,
  Transaction,
  Type,
} from "@thomasfosterau/effect-domain";
import { CrossTenantAccess } from "@thomasfosterau/effect-domain/Errors";
import { sql } from "drizzle-orm";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { layer } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  InstanceRepository,
  Outbox,
  Transaction as PgTransaction,
} from "@thomasfosterau/effect-drizzle-ext-domain";
import {
  Book,
  documents,
  outbox,
  TenantNote,
  tenantNoteTables,
  tenantNoteTree,
  tenantNotes,
  Work,
  workTables,
  workTree,
  works,
} from "../fixtures/schema.ts";
import { change } from "../fixtures/change.ts";

// ── The aggregate ─────────────────────────────────────────────────────────

class Published extends Schema.TaggedClass<Published, { readonly brand: unique symbol }>()(
  "Published",
  { title: Schema.String },
) {}
class Publish extends Schema.TaggedClass<Publish, { readonly brand: unique symbol }>()("Publish", {
  title: Schema.String,
}) {}
class Retitle extends Schema.TaggedClass<Retitle, { readonly brand: unique symbol }>()("Retitle", {
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
}) {}
class Note extends Schema.TaggedClass<Note, { readonly brand: unique symbol }>()("Note", {
  statement: OpenStatement.OpenStatement,
}) {}
class Bind extends Schema.TaggedClass<Bind, { readonly brand: unique symbol }>()("Bind", {
  pages: Schema.Int,
}) {}
class TooShort extends Schema.TaggedError<TooShort, { readonly brand: unique symbol }>()(
  "TooShort",
  {},
) {}

const Works = Aggregate.forRoot(Work, { partition: works, id: Schema.String, events: [Published] })
  .creates(Publish, ({ title }) =>
    Effect.succeed(Decision.accept(Type.of(Work, { title }), [new Published({ title })])),
  )
  .handles(Retitle, (work, { title, subtitle }) =>
    Effect.succeed(
      Decision.accept(Type.patch(work, { title, ...(subtitle !== undefined && { subtitle }) }), []),
    ),
  )
  .handles(Note, (work, { statement }) =>
    Effect.succeed(Decision.accept({ ...work, statements: [...work.statements, statement] }, [])),
  )
  .handles(Bind, (work, { pages }) =>
    Effect.map(Effect.orDie(Type.refine(work, Book, { pages })), (book) =>
      Decision.accept(book, []),
    ),
  )
  .onConstraint("book_pages_positive", () => new TooShort());

/** `Works` after a change that makes an empty title invalid, with no upgrade for old instances. */
const StrictWorks = Aggregate.forRoot(Work, {
  partition: works,
  id: Schema.String,
  events: [Published],
  stored: Works.state.check(
    Schema.makeFilter((work) => work.fields.title !== "" || "an empty title is no longer valid", {
      identifier: "NonEmptyWorkTitle",
      title: "non-empty title",
      description: "a work's title is not empty",
    }),
  ),
});

const TenantNotes = Aggregate.forRoot(TenantNote, {
  partition: tenantNotes,
  id: Schema.String,
  events: [],
});

// ── The backend ───────────────────────────────────────────────────────────

const database = makePgDatabase({ relations: {}, key: "Database" });
const { CurrentTransaction } = database;

const url = Effect.orDie(Config.Redacted("DATABASE_URL_TEST"));
const databaseLayer = Layer.unwrap(
  Effect.map(url, (value) => testDatabaseLayer(database, { url: value })),
);

const chain = makeVersionChain({ tree: workTree, tables: workTables, CurrentTransaction });
const statements = makeDocumentStore({
  table: documents,
  document: Schema.toCodecJson(OpenStatement.Statements),
  CurrentTransaction,
});

const ports = Layer.mergeAll(
  PgTransaction.layer(database),
  InstanceRepository.layer(Works, { chain, statements, CurrentTransaction, actor: "tester" }),
  InstanceRepository.layer(TenantNotes, {
    chain: makeVersionChain({
      tree: tenantNoteTree,
      tables: tenantNoteTables,
      CurrentTransaction,
    }),
    statements,
    CurrentTransaction,
    actor: "tester",
  }),
  Outbox.layer({ outbox: makeOutbox({ table: outbox, CurrentTransaction }), CurrentTransaction }),
);

/** One pool and the ports for a block's specs; a live database runs on the live clock. */
const integration = layer(Layer.provideMerge(ports, databaseLayer), { excludeTestServices: true });
const { inTestTransaction } = makeTestTransaction(database);

const ID = "00000000-0000-4000-8000-00000000a001";

const execute = (command: Publish | Retitle | Note | Bind) =>
  Transaction.atomically(Aggregate.execute(Works, ID, command));

const load = Transaction.atomically(Works.Repository.use((repository) => repository.load(ID)));

const loadStrict = Transaction.atomically(
  StrictWorks.Repository.use((repository) => repository.load(ID)),
).pipe(
  Effect.provide(InstanceRepository.layer(StrictWorks, { chain, statements, CurrentTransaction })),
);

const TENANT_NOTE_ID = "00000000-0000-4000-8000-00000000a002";
const saveTenantNote = Transaction.atomically(
  TenantNotes.Repository.use((repository) =>
    repository.save({
      id: TENANT_NOTE_ID,
      expected: Option.none(),
      state: Type.of(TenantNote, { text: "hello", tenantId: "acme" }),
      change,
    }),
  ),
);
const loadTenantNote = Transaction.atomically(
  TenantNotes.Repository.use((repository) => repository.load(TENANT_NOTE_ID)),
);

const nodeType = Effect.fn("nodeType")(function* () {
  const tx = yield* CurrentTransaction;
  const result = yield* tx.execute<{ readonly type: string }>(
    sql`SELECT type FROM domain.work_node WHERE id = ${ID}`,
  );

  return result.rows[0]?.type;
});

const born = OpenStatement.make(
  "https://schema.org/datePublished",
  OpenStatement.literal("1843", { datatype: "http://www.w3.org/2001/XMLSchema#gYear" }),
);

integration((it) => {
  describe("InstanceRepository", () => {
    it.effect(
      "creates an instance on its type's leaf and loads it back, an absent field absent",
      () =>
        inTestTransaction(
          Effect.gen(function* () {
            expect(yield* load).toEqual(Option.none());
            const executed = yield* execute(new Publish({ title: "Notes" }));
            expect(executed.version).toBe(0n);
            expect(yield* load).toEqual(
              Option.some({
                state: { type: "Work", fields: { title: "Notes" }, statements: [] },
                version: 0n,
              }),
            );
            yield* execute(new Retitle({ title: "Notes on the Engine", subtitle: "Translated" }));
            const retitled = yield* load;
            expect(Option.map(retitled, ({ state, version }) => [state.fields, version])).toEqual(
              Option.some([{ title: "Notes on the Engine", subtitle: "Translated" }, 1n]),
            );
            // Every column is written: a field the instance leaves out clears.
            const repository = yield* Works.Repository;
            yield* Transaction.atomically(
              repository.save({
                id: ID,
                expected: Option.some(1n),
                state: Type.of(Work, { title: "Notes" }),
                change,
              }),
            );
            expect(Option.map(yield* load, ({ state }) => state.fields)).toEqual(
              Option.some({ title: "Notes" }),
            );
          }),
        ),
    );

    it.effect("keeps open statements as one document, versioned with the instance", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* execute(new Publish({ title: "Notes" }));
          yield* execute(new Note({ statement: born }));
          expect(Option.map(yield* load, ({ state }) => state.statements)).toEqual(
            Option.some([born]),
          );
          yield* execute(new Retitle({ title: "Notes, again" }));
          const tx = yield* CurrentTransaction;
          const stored = yield* tx.execute<{ readonly count: string }>(
            sql`SELECT count(*)::text AS count FROM domain.document`,
          );
          // The same statements at the next version reuse the stored document.
          expect(stored.rows[0]?.count).toBe("1");
        }),
      ),
    );

    it.effect(
      "refines an instance to a subtype in one chain move, keeping its id and history",
      () =>
        inTestTransaction(
          Effect.gen(function* () {
            yield* execute(new Publish({ title: "Notes" }));
            yield* execute(new Note({ statement: born }));
            const bound = yield* execute(new Bind({ pages: 66 }));
            expect(bound.version).toBe(2n);
            expect(yield* nodeType()).toBe("Book");
            expect(yield* load).toEqual(
              Option.some({
                state: { type: "Book", fields: { title: "Notes", pages: 66 }, statements: [born] },
                version: 2n,
              }),
            );
            // An update after the move lands on the Book leaf.
            yield* execute(new Retitle({ title: "Sketch of the Analytical Engine" }));
            expect(Option.map(yield* load, ({ state }) => [state.type, state.fields])).toEqual(
              Option.some(["Book", { title: "Sketch of the Analytical Engine", pages: 66 }]),
            );
          }),
        ),
    );

    it.effect(
      "fails VersionConflict for a stale head and maps a named constraint to the rejection",
      () =>
        inTestTransaction(
          Effect.gen(function* () {
            yield* execute(new Publish({ title: "Notes" }));
            const repository = yield* Works.Repository;
            const stale = yield* Effect.exit(
              Transaction.atomically(
                repository.save({
                  id: ID,
                  expected: Option.some(5n),
                  state: Type.of(Work, { title: "Late" }),
                  change,
                }),
              ),
            );
            expect(Exit.findErrorOption(stale)).toMatchObject(
              Option.some({ _tag: "VersionConflict", aggregate: "Work", id: ID }),
            );
            const taken = yield* Effect.exit(execute(new Publish({ title: "Again" })));
            expect(Exit.findErrorOption(taken)).toMatchObject(
              Option.some({ _tag: "AggregateAlreadyExists" }),
            );
            const short = yield* Effect.exit(execute(new Bind({ pages: 0 })));
            expect(Exit.findErrorOption(short)).toMatchObject(Option.some({ _tag: "TooShort" }));
            expect(yield* nodeType()).toBe("Work");
          }),
        ),
    );

    it.effect("loads a tenant-scoped instance in the same tenant", () =>
      inTestTransaction(
        Effect.gen(function* () {
          expect(yield* saveTenantNote).toBe(0n);
          expect(yield* loadTenantNote.pipe(Tenancy.withTenant("acme"))).toEqual(
            Option.some({
              state: {
                type: "TenantNote",
                fields: { text: "hello", tenantId: "acme" },
                statements: [],
              },
              version: 0n,
            }),
          );
        }),
      ),
    );

    it.effect("fails CrossTenantAccess for another tenant's instance", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* saveTenantNote;
          const exit = yield* Effect.exit(loadTenantNote.pipe(Tenancy.withTenant("globex")));
          expect(Exit.findErrorOption(exit)).toEqual(
            Option.some(new CrossTenantAccess({ aggregate: "TenantNote", id: TENANT_NOTE_ID })),
          );
        }),
      ),
    );

    it.effect("fails CrossTenantAccess with no current tenant", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* saveTenantNote;
          const exit = yield* Effect.exit(loadTenantNote);
          expect(Exit.findErrorOption(exit)).toEqual(
            Option.some(new CrossTenantAccess({ aggregate: "TenantNote", id: TENANT_NOTE_ID })),
          );
        }),
      ),
    );

    it.effect("fails StoredStateInvalid for a stored instance its `stored` schema rejects", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* execute(new Publish({ title: "" }));
          const failure = yield* Effect.flip(loadStrict);
          expect(failure).toMatchObject({ _tag: "StoredStateInvalid", aggregate: "Work", id: ID });
          expect(failure.message).toContain("an empty title is no longer valid");
          // The same row still reads under the schema that wrote it.
          expect(Option.map(yield* load, ({ state }) => state.fields)).toEqual(
            Option.some({ title: "" }),
          );
        }),
      ),
    );

    it.effect("fails StoredStateInvalid for open statements that no longer decode", () =>
      inTestTransaction(
        Effect.gen(function* () {
          yield* execute(new Publish({ title: "Notes" }));
          const tx = yield* CurrentTransaction;
          // A statements document in a shape the current schema doesn't accept.
          yield* tx.execute(
            sql`INSERT INTO domain.document (document) VALUES ('[{"property": 1}]'::jsonb)`,
          );
          yield* tx.execute(sql`
            UPDATE domain."Work_version"
            SET open_statements = (SELECT encode(hash, 'hex') FROM domain.document)
            WHERE id = ${ID}`);
          const failure = yield* Effect.flip(load);
          expect(failure).toMatchObject({ _tag: "StoredStateInvalid", aggregate: "Work", id: ID });
        }),
      ),
    );
  });
});
