/**
 * A consumer's view of every package: every subpath imported through its
 * EMITTED declarations (`paths` in tsconfig.json points the package names at
 * `dist/*.d.ts`, and `skipLibCheck` is off). Each block exercises the types a
 * real consumer depends on, so a declaration that degrades to `any` — the
 * hazard `versioned-chain.ts` documents — fails here rather than in an
 * application. Never executed; type-checked only.
 */

import type * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { SqlError } from "effect/sql/SqlError";
import { Resource } from "@thomasfosterau/effect-jsonapi";
import { defineRelations, sql, type InferSelectModel, type SQL } from "drizzle-orm";
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core";
import {
  type AnyPgColumn,
  boolean,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  type PgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { Annotation, PostGis } from "@thomasfosterau/effect-drizzle-ext";
import {
  type DbColumnOf,
  dbColumn,
  dbColumnFor,
  dbTableFor,
  fieldColumns,
  readDbColumn,
  readDbTable,
  defineTree,
  type VersionChainEntry as RootVersionChainEntry,
  type VersionSnapshot as RootVersionSnapshot,
} from "@thomasfosterau/effect-drizzle-ext/Annotation";
import {
  DerivationError,
  deriveFieldCheckConstraints,
  deriveColumnsWith,
} from "@thomasfosterau/effect-drizzle-ext/Derive";
import { makeReferenceRegistry } from "@thomasfosterau/effect-drizzle-ext/References";
import {
  enumCheck,
  discriminatorConstraintsFor,
} from "@thomasfosterau/effect-drizzle-ext/Constraints";
import {
  bytea,
  byteaToHex,
  hexToBytea,
  jsonbSchema,
  timestamps,
  tsvector,
} from "@thomasfosterau/effect-drizzle-ext/Columns";
import {
  boundedPagination,
  combineFilters,
  executeRows,
  pageOf,
  totalCountColumn,
} from "@thomasfosterau/effect-drizzle-ext/Query";
import {
  type ClassifiedError,
  catchUniqueViolation,
  classifyError,
  classifyErrors,
  findPgError,
  UniqueViolation,
} from "@thomasfosterau/effect-drizzle-ext/Errors";
import { makeDatabaseServices } from "@thomasfosterau/effect-drizzle-ext/Database";
import {
  chronologicalOrder,
  type OrderTerm,
  resolveSortOrder,
  type SortableColumns,
  sortableColumnsFor,
  UnsupportedSortError,
} from "@thomasfosterau/effect-drizzle-ext/Sort";
import { insertValues, updateSetMap } from "@thomasfosterau/effect-drizzle-ext/Update";
import {
  makeCurrentVersionView,
  makeSubtypeTables,
  makeTreeTables,
  makeTreeViews,
  type VersionChainEntry,
  type VersionSnapshot,
  versionTimestamps,
} from "@thomasfosterau/effect-drizzle-ext/VersionedChain";
import {
  resourceAttributeProjections,
  resourceColumns,
  dbTable,
} from "@thomasfosterau/effect-drizzle-ext/JsonApi";
import { deriveResourceColumnsWith } from "@thomasfosterau/effect-drizzle-ext/JsonApiDerive";
import {
  asGeography,
  geographyColumn,
  geometryColumn,
  stDistance,
  stDWithin,
  stPoint,
  type Geography,
  type Geometry,
  type SameKindOperand,
  type GeographyOperand,
} from "@thomasfosterau/effect-drizzle-ext/PostGis";
import * as Predicate from "@thomasfosterau/effect-drizzle-ext/Predicate";
import * as Search from "@thomasfosterau/effect-drizzle-ext/Search";
import * as Where from "@thomasfosterau/effect-drizzle-ext/Where";
import { predicateFromFilter } from "@thomasfosterau/effect-drizzle-ext/JsonApi";
import { Filter } from "@thomasfosterau/effect-jsonapi";
import * as Pg from "@thomasfosterau/effect-drizzle-ext-pg";
import * as PgChain from "@thomasfosterau/effect-drizzle-ext-pg/Chain";
import * as PgMigrations from "@thomasfosterau/effect-drizzle-ext-pg/Migrations";
import * as PgDocuments from "@thomasfosterau/effect-drizzle-ext-pg/Documents";
import * as PgJsonPath from "@thomasfosterau/effect-drizzle-ext-pg/JsonPath";
import * as PgVersionedRow from "@thomasfosterau/effect-drizzle-ext-pg/VersionedRow";
import * as PgExternalIds from "@thomasfosterau/effect-drizzle-ext-pg/ExternalIds";
import * as PgOutbox from "@thomasfosterau/effect-drizzle-ext-pg/Outbox";
import * as PgTesting from "@thomasfosterau/effect-drizzle-ext-pg/Testing";
import * as PgTin from "@thomasfosterau/effect-drizzle-ext-pg/Tin";
import * as PgTooling from "@thomasfosterau/effect-drizzle-ext-pg/Tooling";
import type * as Domain from "@thomasfosterau/effect-domain";
import * as PgDomain from "@thomasfosterau/effect-drizzle-ext-domain";
import * as OntologyTree from "@thomasfosterau/effect-drizzle-ext-domain/OntologyTree";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import type { SqlClient } from "effect/sql/SqlClient";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

/** A compile-time assertion: `T` must be exactly `true`. */
type Assert<T extends true> = T;
type Equals<A, B> =
  (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

// ── Annotation ────────────────────────────────────────────────────────────

type PgKind = "text" | "integer" | "boolean" | "timestamp" | "uuid";
const column = dbColumnFor<PgKind>();
const table = dbTableFor<"work" | "agent">();

const fields = {
  title: column(Schema.String, { column: "title", pg: "text", notNull: true }),
  pages: column(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)), {
    column: "pages",
    pg: "integer",
    notNull: false,
  }),
  note: Schema.String,
} as const;

type TitleMeta = DbColumnOf<typeof fields.title>;

export const metas = fieldColumns(fields);
export const titleMeta: Option.Option<{ readonly column: string }> = readDbColumn(fields.title);
export const looseColumn = dbColumn(Schema.Boolean, {
  column: "flag",
  pg: "anything",
  notNull: true,
});

// ── derive ────────────────────────────────────────────────────────────────

const builders = {
  text: (name: string) => text(name),
  integer: (name: string) => integer(name),
  boolean: (name: string) => boolean(name),
  timestamp: (name: string) => timestamp(name, { withTimezone: true }),
  uuid: (name: string) => uuid(name),
};
const references = makeReferenceRegistry();
const derive = deriveColumnsWith(builders, { resolveReference: references.resolve });

export const book = pgTable(
  "book",
  { id: uuid("id").primaryKey(), ...derive.fromFields(fields), ...timestamps() },
  (target) => deriveFieldCheckConstraints(fields, "book")(target),
);
references.register(book);

type BookRow = typeof book.$inferSelect;

// ── constraints ───────────────────────────────────────────────────────────

const discriminator = discriminatorConstraintsFor<"work" | "agent">({
  leaves: (level) => (level === "work" ? ["books", "films"] : []),
});
export const branch = pgTable(
  "work_branch",
  { id: uuid("id").primaryKey(), type: text("type").notNull(), kind: text("kind") },
  (target) => [
    discriminator.typeUnique("work", target),
    enumCheck("work_branch_kind_valid", target.kind, ["fiction", "non_fiction"]),
  ],
);

// ── columns ───────────────────────────────────────────────────────────────

const Payload = Schema.Struct({ a: Schema.Finite });
export const blob = pgTable("blob", {
  hash: bytea("hash").notNull(),
  search: tsvector("search"),
  payload: jsonbSchema(Payload)("payload").notNull(),
});
type BlobRow = typeof blob.$inferSelect;
export const roundTrip: Uint8Array = hexToBytea(byteaToHex(new Uint8Array([1, 2])));

// ── postgis ───────────────────────────────────────────────────────────────

export const site = pgTable("site", {
  footprint: geometryColumn("footprint", { type: "Polygon", srid: 4326 }).notNull(),
  location: geographyColumn("location", { type: "Point", srid: 4326 }).notNull(),
});
type SiteRow = typeof site.$inferSelect;
const here = asGeography(stPoint(151.2, -33.8, 4326));
export const nearSite: SQL<boolean> = stDWithin(site.location, here, 500);
export const siteDistance: SQL<number> = stDistance(site.location, here);
// The root entry's `PostGis` namespace is the `./PostGis` module itself.
export const nearSiteFromRoot: SQL<boolean> = PostGis.stDWithin(site.location, here, 500);

// ── query ─────────────────────────────────────────────────────────────────

export const where: SQL | undefined = combineFilters(sql`1 = 1`, undefined);
// A type-level fixture: only the `Page` type `pageOf` infers from a `BookRow`
// is asserted, so the row is declared, never built.
declare const bookRow: BookRow;
export const page = pageOf([{ ...bookRow, [`__totalCount`]: 3 }], (row) => row.title);
export const total = totalCountColumn;
const pagination = boundedPagination({ maxLimit: 100, defaultLimit: 20 });
export const rows: Effect.Effect<
  ReadonlyArray<{ readonly one: number }>,
  EffectDrizzleQueryError | Schema.SchemaError
> = executeRows(
  { execute: () => Effect.succeed([{ one: 1 }]) },
  sql`select 1 as one`,
  Schema.Struct({ one: Schema.Finite }),
);

// ── errors ────────────────────────────────────────────────────────────────

/** An arbitrary failure value for the classifiers, which accept any. */
class ProbeError extends Schema.TaggedError<ProbeError>()("ProbeError", {
  message: Schema.String,
}) {}

export const classified: Option.Option<ClassifiedError> = classifyError(
  new ProbeError({ message: "x" }),
);
export const facts = findPgError(new ProbeError({ message: "x" }));
export const recovered = Effect.fail(
  new UniqueViolation({
    constraint: Option.some("book_pkey"),
    table: Option.none(),
    detail: Option.none(),
    cause: new ProbeError({ message: "dup" }),
  }),
).pipe(catchUniqueViolation((violation) => Effect.succeed(violation.constraint)));
export const classifiedInChannel = Effect.fail(new ProbeError({ message: "x" })).pipe(
  classifyErrors,
);

// ── database ──────────────────────────────────────────────────────────────

interface FakeTx {
  readonly select: unknown;
  readonly selectDistinct: unknown;
  readonly selectDistinctOn: unknown;
  readonly with: unknown;
  readonly $count: unknown;
  readonly transaction: <A, E, R>(
    f: (tx: FakeTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}
const services = makeDatabaseServices<FakeTx, FakeTx>()({ key: "Database" });
export type Database = typeof services.Database.Identifier;
export const inTx = services.transact(Effect.as(services.readHandle, 1));

// ── versioned-chain ───────────────────────────────────────────────────────

const core = pgSchema("core");
const node = core.table("node", { id: uuid("id").primaryKey(), type: text("type").notNull() });
const nodeVersion = core.table("node_version", {
  id: uuid("id").notNull(),
  version: integer("version").notNull(),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
});
const defineSubtypeTables = makeSubtypeTables<undefined>(() => []);
const film = defineSubtypeTables(core, {
  name: "film",
  parentId: node.id,
  parentVersion: nodeVersion,
  columns: { title: text("title").notNull(), runtime: integer("runtime") },
});
type FilmVersionRow = typeof film.version.$inferSelect;

const currentVersionView = makeCurrentVersionView({
  rootVersion: nodeVersion,
  identity: node,
  merge: { type: node.type },
});
export const filmView = currentVersionView(core, "film_view", {
  leaf: film.version,
  columns: { id: film.version.id, title: film.version.title },
});
type FilmViewRow = typeof filmView.$inferSelect;

export const filmTimestamps = versionTimestamps({
  timestamp: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
});
type Snapshot = VersionSnapshot<"create", { readonly draft?: boolean }>;

// ── tree views ────────────────────────────────────────────────────────────

const ontologyTree = defineTree({
  work: {
    columns: { title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }) },
  },
  novel: {
    parent: "work",
    leaf: { words: dbColumn(Schema.Finite, { column: "words", pg: "integer", notNull: false }) },
    keyed: {
      name: "locale",
      columns: { blurb: dbColumn(Schema.String, { column: "blurb", pg: "text", notNull: false }) },
    },
  },
});
const ontology = pgSchema("ontology");
const ontologyTables = makeTreeTables(ontologyTree, {
  schema: ontology,
  builders: {
    text: (character: string) => text(character),
    integer: (character: string) => integer(character),
  },
  root: { pointers: ["live"] },
  levels: {
    work: { stableColumns: { workKey: text("work_key") } },
    novel: { stableColumns: { externalId: text("external_id").notNull() } },
  },
});
export const ontologyViews = makeTreeViews(ontologyTree, ontologyTables, {
  schema: ontology,
  branches: { work: true },
  pointers: { live: ["novel"] },
});
type NovelViewRow = typeof ontologyViews.leaves.novel.$inferSelect;
type WorkViewRow = typeof ontologyViews.branches.work.$inferSelect;
type NovelLocaleRow = typeof ontologyViews.keyed.novel.$inferSelect;
type NovelLiveRow = typeof ontologyViews.pointers.live.leaves.novel.$inferSelect;
type NovelLocaleLiveRow = typeof ontologyViews.pointers.live.keyed.novel.$inferSelect;
type NovelLocaleTableRow = typeof ontologyTables.keyed.novel.$inferSelect;
type LivePointerRow = typeof ontologyTables.pointers.live.$inferSelect;
type NovelStableRow = typeof ontologyTables.levels.novel.stable.$inferSelect;
export const novelAsOf = ontologyViews.asOf("novel", { version: 0n });

// ── chain ─────────────────────────────────────────────────────────────────

const chainDatabase = Pg.PgDatabase.makePgDatabase({ relations: {}, key: "ChainDb" });
export const chain = PgChain.makeVersionChain({
  tree: ontologyTree,
  tables: ontologyTables,
  CurrentTransaction: chainDatabase.CurrentTransaction,
});
export const novelCreated = chain.novel.create({
  state: { title: "Dune", words: 1 },
  stable: { externalId: "Q190192" },
  actor: undefined,
});
type NovelStableInput = NonNullable<Parameters<typeof chain.novel.create>[0]["stable"]>;
export const novelUpdated = chain.novel.update({ id: "x", patch: { words: null }, actor: "a" });
export const novelSnapshot = chain.novel.getVersion("x", 0n);
type NovelState = Effect.Success<typeof novelSnapshot>["state"];
export const novelLoaded = chain.novel.load("x");
type NovelPointerName = Parameters<typeof chain.novel.setPointer>[0]["pointer"];

// ── sort ──────────────────────────────────────────────────────────────────

export const filmSortable: SortableColumns = sortableColumnsFor(filmView);
export const filmOrder = resolveSortOrder({
  view: filmView,
  sort: [{ field: "title", direction: "desc" }],
});
export const bookOrder = chronologicalOrder({ view: { ...book, timestamp: book.createdAt } });
export const sortRejected = Effect.fail(new UnsupportedSortError({ field: "x", allowed: [] }));

// ── update ────────────────────────────────────────────────────────────────

declare const bookUpdate: {
  readonly id: string;
  readonly title?: string;
  readonly pages?: number | null | undefined;
};
export const bookSet = updateSetMap(bookUpdate, ["title", "pages"] as const);
export const bookValues = insertValues(bookUpdate, ["title"] as const);

// ── jsonapi ───────────────────────────────────────────────────────────────

const PersonResource = dbTable(
  Resource.make("people", {
    attributes: {
      name: Resource.attribute(
        column(Schema.String, { column: "name", pg: "text", notNull: true }),
      ),
    },
  }),
  { name: "person", level: "agent" },
);
export const personColumns = resourceColumns(PersonResource);
export const personProjections = resourceAttributeProjections(PersonResource);
export const personTable = table(PersonResource, { name: "person", level: "agent" });
export const personTableMeta = readDbTable(PersonResource);
const deriveResource = deriveResourceColumnsWith(builders);
export const person = pgTable("person", {
  id: uuid("id").primaryKey(),
  ...deriveResource(PersonResource),
});

// ── pg ────────────────────────────────────────────────────────────────────

const appDatabase = Pg.PgDatabase.makePgDatabase({ relations: {}, key: "AppDb" });
export type AppDb = typeof appDatabase.Database.Identifier;
export const appWrite = appDatabase.transact(Effect.as(appDatabase.readHandle, "written"));
export const appLayer: Layer.Layer<"AppDb", never, PgClient.PgClient> = appDatabase.layer;
export const appBooks = appDatabase.queries
  .select({ id: book.id, title: book.title })
  .from(book)
  .where(sql`true`);
export const appInserted = appDatabase.queries
  .insert(book)
  .values({ id: "b", title: "t", pages: null })
  .returning({ id: book.id });
const locatingDatabase = Pg.PgDatabase.makePgDatabase({
  relations: defineRelations({ book }),
  key: "LocatingDb",
});
export const located = locatingDatabase.locate({ code: "23505", table: "book" });
export const pooled: Layer.Layer<PgClient.PgClient, SqlError> = Pg.PgDatabase.pgClientFromPool({
  connectionString: Redacted.make("postgresql://postgres@127.0.0.1:5432/app"),
});
export const pinged: Layer.Layer<PgClient.PgClient, SqlError> = Pg.PgDatabase.pgClientFromUrl({
  url: Redacted.make("postgresql://postgres@127.0.0.1:5432/app"),
  maxConnections: 1,
});
const testTransaction = PgTesting.makeTestTransaction(appDatabase);
export const savepointed = testTransaction.attemptInSavepoint(Effect.succeed(1));
export const retryable: boolean = PgTesting.isRetryableConnectFailure(
  new ProbeError({ message: "x" }),
);
export const testLayer: Layer.Layer<"AppDb", SqlError> = PgTesting.testDatabaseLayer(appDatabase, {
  url: Redacted.make("postgresql://postgres@127.0.0.1:5432/test"),
});

// ── pg: migrations, provisioning, tooling ─────────────────────────────────

export const migrated = PgMigrations.applyMigrations("/app/migrations");
export const migrations = PgMigrations.readMigrations("/app/migrations");
export const provisioned = PgTesting.provisionTestDatabase({
  migrationsDir: "/app/migrations",
  dbNamePrefix: "app",
  image: "postgres:17",
});
export const source = PgTesting.resolveDatabaseSource({
  migrationsDir: "/app/migrations",
  dbNamePrefix: "app",
  image: "postgres:17",
});
export const testDatabaseSettings: Effect.Effect<
  PgTesting.TestDatabaseSettings,
  Config.ConfigError
> = PgTesting.TestDatabaseConfig.parse(ConfigProvider.fromEnvRecord({}));
export const legacySource = PgTesting.resolveDatabaseSource({
  env: {},
  migrationsDir: "/app/migrations",
  dbNamePrefix: "app",
  image: "postgres:17",
});
export const drift = PgTooling.checkMigrationDrift({
  schema: {},
  migrationsDir: "/app/migrations",
});

/**
 * A caller forwarding its own optional into Drizzle-facing config under
 * `exactOptionalPropertyTypes`: compiles only while that member is spelled
 * `?: T | undefined`. Options bags the library
 * reads itself take a bare `?: T`, so a caller omits
 * an absent member there instead.
 */
export const forwardOptionals = (forwarded: { readonly versionDefault?: bigint }) =>
  defineSubtypeTables(core, {
    name: "short",
    parentId: node.id,
    parentVersion: nodeVersion,
    columns: {},
    versionDefault: forwarded.versionDefault,
  });

export const views = PgTooling.checkViewDependencies({ schema: {} });
export const dagIssues: ReadonlyArray<string> = PgTooling.checkDagIntegrity([]);

// ── tin ───────────────────────────────────────────────────────────────────

export const post = pgTable(
  "post",
  { id: uuid("id").primaryKey(), body: text("body").notNull() },
  (target) => [PgTin.tinIndex("post_body_tin", target.body, { stemmer: "en" })],
);
export const tinMatch = PgTin.matches(post.body, "apple");
export const tinScore = PgTin.score(post, { k1: 1.5 });
export const tinHighlight = PgTin.highlight(post.body, { begin: "<mark>" });
export const tinPhrase = PgTin.phrase("AND");
export const tinFromRoot = Pg.Tin.matches(post.body, "apple");

// ── Outbox ────────────────────────────────────────────────────────────────

const outboxDatabase = Pg.PgDatabase.makePgDatabase({ relations: {}, key: "OutboxDb" });
export const outboxTable = pgTable(
  "outbox",
  PgOutbox.outboxColumns(),
  PgOutbox.outboxConstraints("outbox"),
);
export const outbox = PgOutbox.makeOutbox({
  table: outboxTable,
  CurrentTransaction: outboxDatabase.CurrentTransaction,
});
export const outboxAppend = outbox.append([
  { stream: "a", streamVersion: 0n, eventIndex: 0, type: "Happened", payload: {} },
]);
export const outboxDrain = outbox.drain(() => Effect.fail("down" as const));
type OutboxRow = typeof outboxTable.$inferSelect;

// ── effect-domain's ports ─────────────────────────────────────────────────

export const domainTransaction = PgDomain.Transaction.layer(outboxDatabase);
export const domainOutbox = PgDomain.Outbox.layer({
  outbox,
  CurrentTransaction: outboxDatabase.CurrentTransaction,
});
export const localeField = OntologyTree.translationField("title");

// ── Predicate, Where, Search ──────────────────────────────────────────────

export const predicate = Predicate.and(
  Predicate.eq("title", "Dune"),
  Predicate.not(Predicate.isNull("year")),
);
export const filterPredicate = predicateFromFilter(Filter.eq("title", "Dune"));
const searchDoc = pgTable("search_doc", {
  title: text("title"),
  config: Search.regconfig("config").notNull(),
  ids: Search.textArray("ids").notNull(),
});
export const wherePredicate = Where.render(predicate, { title: searchDoc.title });
export const searchVector = Search.weightedTsvector(searchDoc.config, { A: searchDoc.title });
export const searchRank = Search.trigram({ column: searchDoc.title, query: "dune" });
type SearchDocRow = typeof searchDoc.$inferSelect;

// ── Documents, ExternalIds ────────────────────────────────────────────────

export const documentTable = pgTable("document", PgDocuments.documentColumns());
export const documents = PgDocuments.makeDocumentStore({
  table: documentTable,
  document: Schema.Struct({ title: Schema.String }),
  CurrentTransaction: outboxDatabase.CurrentTransaction,
});
export const documentPut = documents.put({ title: "Dune" });
export const documentGet = documents.get("x");
type DocumentRow = typeof documentTable.$inferSelect;
const referenceArray = PgJsonPath.makeJsonPathArray({
  path: 'strict $.** ? (@.type == "reference").attrs',
  element: Schema.Struct({ kind: Schema.String, id: Schema.String }),
});
export const referencingTable = pgTable(
  "referencing",
  {
    id: uuid("id").primaryKey(),
    body: jsonb("body").notNull(),
    refs: referenceArray.column("refs", (): AnyPgColumn => referencingTable.body),
  },
  (columns) => [referenceArray.index("referencing_refs_idx", columns.refs)],
);
export const referencesNote = referenceArray.contains(referencingTable.refs, {
  kind: "note",
  id: "x",
});
type ReferencingRow = typeof referencingTable.$inferSelect;
const externalIdNode = pgTable("node", { id: uuid("id").primaryKey() });
export const externalIdTable = PgExternalIds.makeExternalIdTable({ identity: externalIdNode });
export const externalIds = PgExternalIds.makeExternalIdStore({
  table: externalIdTable,
  CurrentTransaction: outboxDatabase.CurrentTransaction,
});
export const externalIdLink = externalIds.link({
  authority: "wikidata",
  externalId: "Q1",
  nodeId: "x",
});
type ExternalIdRow = typeof externalIdTable.$inferSelect;

// ── VersionedRow ──────────────────────────────────────────────────────────

export const accountTable = pgTable("account", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  ...PgVersionedRow.versionColumn(),
});
export const accounts = PgVersionedRow.makeVersionedRow({
  table: accountTable,
  CurrentTransaction: outboxDatabase.CurrentTransaction,
});
export const accountLoaded = accounts.load("x");
type AccountValues = PgVersionedRow.VersionedRowValues<typeof accountTable>;

/**
 * Every compile-time assertion, exported so `noUnusedLocals` keeps them and a
 * failing one names itself in the error.
 */
export type Checks = [
  /** _titleMetaIsPrecise */ Assert<Equals<TitleMeta["pg"], "text">>,
  /** _titleNotNull */ Assert<Equals<TitleMeta["notNull"], true>>,
  /** _bookTitleIsString */ Assert<Equals<BookRow["title"], string>>,
  /** _bookPagesIsNullable */ Assert<Equals<BookRow["pages"], number | null>>,
  /** _bookCreatedAt */ Assert<Equals<BookRow["createdAt"], Date>>,
  /** _derivationErrorIsTagged */ Assert<Equals<DerivationError["_tag"], "DerivationError">>,
  /** _hashIsBytes */ Assert<Equals<BlobRow["hash"], Uint8Array>>,
  /** _footprintIsGeometry */ Assert<Equals<SiteRow["footprint"], Geometry>>,
  /** _locationIsGeography */ Assert<Equals<SiteRow["location"], Geography>>,
  /** _rootPostGisIsSubpath */ Assert<Equals<typeof PostGis.stDWithin, typeof stDWithin>>,
  /** _rootAnnotationIsSubpath */ Assert<Equals<typeof Annotation.dbColumn, typeof dbColumn>>,
  /** _sameKindIsGeography */ Assert<
    Equals<SameKindOperand<typeof site.location>, GeographyOperand>
  >,
  /** _payloadIsDecoded */ Assert<Equals<BlobRow["payload"], { readonly a: number }>>,
  /** _pageItems */ Assert<Equals<(typeof page)["items"], readonly string[]>>,
  /** _limitIsNumber */ Assert<Equals<(typeof pagination.Limit)["Type"], number>>,
  /** _recoveredSucceeds */ Assert<Equals<Effect.Success<typeof recovered>, Option.Option<string>>>,
  /** _databaseKey */ Assert<Equals<Database, "Database">>,
  /** _txKey */ Assert<
    Equals<typeof services.CurrentTransaction.Identifier, "Database/CurrentTransaction">
  >,
  /** _transactRequiresDatabase */ Assert<Equals<Effect.Services<typeof inTx>, "Database">>,
  /** _filmId */ Assert<Equals<FilmVersionRow["id"], string>>,
  /** _filmVersion */ Assert<Equals<FilmVersionRow["version"], bigint>>,
  /** _filmTitle */ Assert<Equals<FilmVersionRow["title"], string>>,
  /** _filmRuntime */ Assert<Equals<FilmVersionRow["runtime"], number | null>>,
  /** _viewId */ Assert<Equals<FilmViewRow["id"], string>>,
  /** _viewType */ Assert<Equals<FilmViewRow["type"], string>>,
  /** _novelViewId */ Assert<Equals<NovelViewRow["id"], string>>,
  /** _novelViewVersion */ Assert<Equals<NovelViewRow["version"], bigint>>,
  /** _novelViewTitle */ Assert<Equals<NovelViewRow["title"], string>>,
  /** _novelViewCreatedAt */ Assert<Equals<NovelViewRow["createdAt"], Date>>,
  /** _workViewType */ Assert<Equals<WorkViewRow["type"], string>>,
  /** _workViewTitle */ Assert<Equals<WorkViewRow["title"], string>>,
  /** _novelLocale */ Assert<Equals<NovelLocaleRow["locale"], string | null>>,
  /** _novelLocaleBlurb */ Assert<Equals<NovelLocaleRow["blurb"], string | null>>,
  /** _novelLiveAt */ Assert<Equals<NovelLiveRow["liveAt"], Date>>,
  /** _novelLiveVersion */ Assert<Equals<NovelLiveRow["version"], bigint>>,
  /** _novelLocaleLiveAt */ Assert<Equals<NovelLocaleLiveRow["liveAt"], Date>>,
  /** _keyedTableLocale */ Assert<Equals<NovelLocaleTableRow["locale"], string>>,
  /** _pointerVersion */ Assert<Equals<LivePointerRow["version"], bigint | null>>,
  /** _stableTableExternalId */ Assert<Equals<NovelStableRow["externalId"], string>>,
  /** _stableTableType */ Assert<Equals<NovelStableRow["type"], string | null>>,
  /** _novelViewExternalId */ Assert<Equals<NovelViewRow["externalId"], string>>,
  /** _novelViewWorkKey */ Assert<Equals<NovelViewRow["workKey"], string | null>>,
  /** _workViewWorkKey */ Assert<Equals<WorkViewRow["workKey"], string | null>>,
  /** _novelLiveExternalId */ Assert<Equals<NovelLiveRow["externalId"], string>>,
  /** _chainStableExternalId */ Assert<Equals<NovelStableInput["externalId"], string>>,
  /** _chainStableWorkKey */ Assert<Equals<NovelStableInput["workKey"], string | null | undefined>>,
  /** _chainStateTitle */ Assert<Equals<NovelState["title"], string>>,
  /** _chainStateWords */ Assert<Equals<NovelState["words"], number | null>>,
  /** _chainCreateRequiresTx */ Assert<
    Equals<Effect.Services<typeof novelCreated>, "ChainDb/CurrentTransaction">
  >,
  /** _chainUpdateErrors */ Assert<
    Equals<
      Exclude<
        Effect.Error<typeof novelUpdated>,
        { readonly _tag: "EffectDrizzleQueryError" }
      >["_tag"],
      "NodeNotFound" | "StaleVersion" | "VersionConflict"
    >
  >,
  /** _novelAsOfAlias */ Assert<Equals<(typeof novelAsOf)["_"]["alias"], "novel_as_of">>,
  /** _appDbKey */ Assert<Equals<AppDb, "AppDb">>,
  /** _appTxKey */ Assert<
    Equals<typeof appDatabase.CurrentTransaction.Identifier, "AppDb/CurrentTransaction">
  >,
  /** _appWriteRequiresDb */ Assert<Equals<Effect.Services<typeof appWrite>, "AppDb">>,
  /** _appSelectRows */ Assert<
    Equals<Effect.Success<typeof appBooks>, { id: string; title: string }[]>
  >,
  /** _appSelectRequiresDb */ Assert<Equals<Effect.Services<typeof appBooks>, "AppDb">>,
  /** _classifyErrorsWidens */ Assert<
    Equals<Effect.Error<typeof classifiedInChannel>, ProbeError | ClassifiedError>
  >,
  /** _locatedKey */ Assert<Equals<Option.Option.Value<typeof located>["key"], "book">>,
  /** _locatedTable */ Assert<Equals<Option.Option.Value<typeof located>["table"], typeof book>>,
  /** _appSelectError */ Assert<
    Equals<Effect.Error<typeof appBooks>, EffectDrizzleQueryError | ClassifiedError>
  >,
  /** _appInsertReturning */ Assert<Equals<Effect.Success<typeof appInserted>, { id: string }[]>>,
  /** _appInsertRequiresDb */ Assert<Equals<Effect.Services<typeof appInserted>, "AppDb">>,
  /** _savepointRequiresTx */ Assert<
    Equals<Effect.Services<typeof savepointed>, "AppDb/CurrentTransaction">
  >,
  /** _personName */ Assert<Equals<(typeof person.$inferSelect)["name"], string>>,
  /** _projectionColumn */ Assert<
    Equals<(typeof personProjections)[number]["column"], Option.Option<string>>
  >,
  /** _filmOrder */ Assert<
    Equals<typeof filmOrder, Effect.Effect<ReadonlyArray<OrderTerm>, UnsupportedSortError>>
  >,
  /** _bookOrder */ Assert<Equals<Effect.Error<typeof bookOrder>, UnsupportedSortError>>,
  /** _sortErrorTag */ Assert<
    Equals<Effect.Error<typeof sortRejected>["_tag"], "UnsupportedSortError">
  >,
  /** _sortErrorCode */ Assert<Equals<UnsupportedSortError["code"], "unsupported.sort-field">>,
  /** _bookSet */ Assert<
    Equals<typeof bookSet, { readonly title?: string; readonly pages?: number | null }>
  >,
  /** _bookValues */ Assert<Equals<typeof bookValues, { readonly title?: string }>>,
  /** _entryAction */ Assert<Equals<VersionChainEntry["action"], "create" | "update" | "delete">>,
  /** _snapshotDraft */ Assert<Equals<Snapshot["draft"], boolean | undefined>>,
  /** _snapshotVersion */ Assert<Equals<Snapshot["version"], bigint>>,
  /** _entryTimestamp */ Assert<Equals<VersionChainEntry["timestamp"], DateTime.Utc>>,
  // `./Annotation` (Drizzle-free) exports the same read shapes as
  // `./VersionedChain`.
  /** _rootEntry */ Assert<Equals<RootVersionChainEntry, VersionChainEntry>>,
  /** _rootEntryAction */ Assert<
    Equals<RootVersionChainEntry<"publish">, VersionChainEntry<"publish">>
  >,
  /** _rootSnapshot */ Assert<Equals<RootVersionSnapshot, VersionSnapshot>>,
  /** _rootSnapshotExtra */ Assert<
    Equals<RootVersionSnapshot<"create", { readonly draft?: boolean }>, Snapshot>
  >,
  // `columns` is still Drizzle's erased select row, spelled without Drizzle.
  /** _snapshotColumns */ Assert<
    Equals<RootVersionSnapshot["columns"], Readonly<InferSelectModel<PgTable>>>
  >,
  /** _snapshotColumnsSchema */ Assert<
    Equals<Snapshot["columns"], Schema.$Record<Schema.String, Schema.Unknown>["Type"]>
  >,
  /** _migrated */ Assert<
    Equals<
      typeof migrated,
      Effect.Effect<
        number,
        PgMigrations.MigrationError | PlatformError,
        SqlClient | FileSystem.FileSystem | Path.Path
      >
    >
  >,
  /** _migrationName */ Assert<Equals<Effect.Success<typeof migrations>[number]["name"], string>>,
  /** _provisionedUrl */ Assert<
    Equals<Effect.Success<typeof provisioned>["url"], Redacted.Redacted<string>>
  >,
  /** _provisionedScoped */ Assert<
    Equals<Effect.Services<typeof provisioned>, FileSystem.FileSystem | Path.Path | Scope.Scope>
  >,
  /** _sourceTags */ Assert<
    Equals<Effect.Success<typeof source>["_tag"], "Explicit" | "LocalServer" | "Container">
  >,
  /** _sourceErrors */ Assert<
    Equals<
      Effect.Error<typeof source>,
      PgTesting.DatabaseUnreachable | PgTesting.InvalidDatabasePrefix | Config.ConfigError
    >
  >,
  /** _driftServices */ Assert<
    Equals<Effect.Services<typeof drift>, FileSystem.FileSystem | Path.Path | ChildProcessSpawner>
  >,
  /** _driftErrorTag */ Assert<
    Equals<PgTooling.MigrationDriftError["_tag"], "MigrationDriftError">
  >,
  /** _viewCount */ Assert<Equals<Effect.Success<typeof views>, { readonly viewCount: number }>>,
  /** _viewError */ Assert<
    Equals<Effect.Error<typeof views>, PgTooling.ViewDependencyError | PgTooling.SchemaDiffError>
  >,
  /** _outboxSeq */ Assert<Equals<OutboxRow["seq"], bigint>>,
  /** _outboxPublishedAt */ Assert<Equals<OutboxRow["publishedAt"], Date | null>>,
  /** _outboxAppendRequiresTx */ Assert<
    Equals<Effect.Services<typeof outboxAppend>, "OutboxDb/CurrentTransaction">
  >,
  /** _outboxDrainSucceeds */ Assert<Equals<Effect.Success<typeof outboxDrain>, number>>,
  /** _outboxDrainKeepsPublishError */ Assert<
    Equals<Exclude<Effect.Error<typeof outboxDrain>, Effect.Error<typeof outboxAppend>>, "down">
  >,
  /** _domainTransaction */ Assert<
    Equals<typeof domainTransaction, Layer.Layer<Domain.Transaction.Transaction, never, "OutboxDb">>
  >,
  /** _domainOutbox */ Assert<Equals<typeof domainOutbox, Layer.Layer<Domain.Outbox.Outbox>>>,
  /** _localeField */ Assert<Equals<typeof localeField, string>>,
  /** _predicate */ Assert<Equals<typeof predicate, Predicate.Predicate<never>>>,
  /** _filterPredicate */ Assert<Equals<typeof filterPredicate, Predicate.Predicate>>,
  /** _where */ Assert<Equals<typeof wherePredicate, Option.Option<SQL>>>,
  /** _searchVector */ Assert<Equals<typeof searchVector, SQL>>,
  /** _searchRank */ Assert<Equals<typeof searchRank, Option.Option<Search.Rank>>>,
  /** _searchConfig */ Assert<Equals<SearchDocRow["config"], string>>,
  /** _searchIds */ Assert<Equals<SearchDocRow["ids"], ReadonlyArray<string>>>,
  /** _documentHash */ Assert<Equals<DocumentRow["hash"], Uint8Array>>,
  /** _jsonPathRefs */ Assert<
    Equals<ReferencingRow["refs"], ReadonlyArray<{ readonly kind: string; readonly id: string }>>
  >,
  /** _jsonPathContains */ Assert<Equals<Effect.Success<typeof referencesNote>, SQL<boolean>>>,
  /** _documentPut */ Assert<Equals<Effect.Success<typeof documentPut>, PgDocuments.PutResult>>,
  /** _documentGet */ Assert<
    Equals<Effect.Success<typeof documentGet>, Option.Option<{ readonly title: string }>>
  >,
  /** _documentRequiresTx */ Assert<
    Equals<Effect.Services<typeof documentPut>, "OutboxDb/CurrentTransaction">
  >,
  /** _externalIdNode */ Assert<Equals<ExternalIdRow["nodeId"], string>>,
  /** _externalIdLink */ Assert<
    Equals<Effect.Success<typeof externalIdLink>, PgExternalIds.LinkResult>
  >,
  /** _novelLoaded */ Assert<
    Equals<Effect.Success<typeof novelLoaded>, Option.Option<Effect.Success<typeof novelSnapshot>>>
  >,
  /** _novelPointerName */ Assert<Equals<NovelPointerName, "live">>,
  /** _accountVersion */ Assert<
    Equals<Option.Option.Value<Effect.Success<typeof accountLoaded>>["version"], bigint>
  >,
  /** _accountValues */ Assert<Equals<AccountValues, { name: string }>>,
  /** _tinMatch */ Assert<Equals<typeof tinMatch, SQL<boolean>>>,
  /** _tinScore */ Assert<Equals<typeof tinScore, SQL<number>>>,
  /** _tinHighlight */ Assert<Equals<typeof tinHighlight, SQL<string>>>,
  /** _tinFromRoot */ Assert<Equals<typeof tinFromRoot, SQL<boolean>>>,
  /** _tinPhrase */ Assert<Equals<typeof tinPhrase, Option.Option<string>>>,
  /** _timestamps */ Assert<
    Equals<
      typeof filmTimestamps,
      { readonly createdAt: DateTime.Utc; readonly updatedAt: DateTime.Utc }
    >
  >,
];
