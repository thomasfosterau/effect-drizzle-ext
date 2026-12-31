/**
 * The fixture schema the migration tooling is proven against: a small
 * stable + version table pair and one view over them, in its own `fixture`
 * Postgres schema so nothing collides with the `TEMPORARY` tables the other
 * integration specs create; and an ontology tree's derived tables
 * (`makeTreeTables`) and read views (`makeTreeViews`) in an `ontology`
 * schema, which the tree integration specs exercise; and `./Outbox`'s table
 * in the `fixture` schema.
 *
 * `migrations/` beside this file is drizzle-kit's output for it, generated
 * with `drizzle.config.ts` (`vp exec drizzle-kit generate --config
 * tests/fixtures/drizzle.config.ts --name <slug>` from `packages/pg`) and
 * never hand-edited: the integration suite's global setup provisions its
 * database by applying it through `provisionTestDatabase`, and the
 * `./Tooling` guards assert zero drift and no view-on-view edge against it.
 *
 * @module packages/pg/tests/fixtures/schema
 */

import { dbColumn, defineTree } from "@thomasfosterau/effect-drizzle-ext/Annotation";
import type { ColumnBuilders } from "@thomasfosterau/effect-drizzle-ext/Derive";
import { makeTreeTables, makeTreeViews } from "@thomasfosterau/effect-drizzle-ext/VersionedChain";
import { eq } from "drizzle-orm";
import {
  bigint,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
  type ExtraConfigColumn,
} from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { outboxColumns, outboxConstraints } from "../../src/Outbox.ts";

/** The fixture reads a key it never declared. */
class MissingFixtureKey extends Schema.TaggedError<MissingFixtureKey>()("MissingFixtureKey", {
  key: Schema.String,
}) {}

/** A key the fixture itself declares, so absence means the fixture is wrong. */
const declared = <A>(record: Readonly<Record<string, A>>, key: string): A =>
  Option.getOrElse(Record.get(record, key), () => {
    throw new MissingFixtureKey({ key });
  });

export const fixture = pgSchema("fixture");

export const widget = fixture.table("widget", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
});

export const widgetVersion = fixture.table("widget_version", {
  id: uuid("id")
    .notNull()
    .references(() => widget.id),
  version: bigint("version", { mode: "bigint" }).notNull(),
  name: text("name").notNull(),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
});

export const widgetView = fixture.view("widget_view").as((qb) =>
  qb
    .select({
      id: widget.id,
      slug: widget.slug,
      name: widgetVersion.name,
      timestamp: widgetVersion.timestamp,
    })
    .from(widget)
    .innerJoin(widgetVersion, eq(widget.id, widgetVersion.id)),
);

// ── A transactional outbox ─────────────────────────

/** `./Outbox`'s table, built from its columns as an application would. */
export const outbox = fixture.table("outbox", outboxColumns(), outboxConstraints("outbox"));

// ── An ontology tree ─────────────────────────

const ontologyBuilders = {
  text: (column: string) => text(column),
  integer: (column: string) => integer(column),
} satisfies ColumnBuilders<"text" | "integer">;

/**
 * A small tree with the shapes the version-chain slices need: a work spine
 * whose level column reaches two leaves, a localised leaf (`essay`, keyed by
 * locale), a fact-scoped level, a refinable agent branch whose `person`
 * leaf carries an external key on its stable table, unique across persons, and
 * a `collection` branch with a `series` marker between it and two of its three
 * leaves, the marker carrying a stable column; and a refinable `realm` branch
 * whose `party` leaf has children, so a party can be refined to a `member`
 * (one added level, with a stable column) or a `band` (two, the `guild`
 * marker's column required); and a refinable `artefact` branch holding a
 * diamond: `ebook` has two parents, the `printed` and `digital` leaves.
 */
export const ontologyTree = defineTree({
  work: {
    columns: { title: dbColumn(Schema.String, { column: "title", pg: "text", notNull: true }) },
  },
  book: {
    parent: "work",
    leaf: { pages: dbColumn(Schema.Finite, { column: "pages", pg: "integer", notNull: false }) },
  },
  essay: {
    parent: "work",
    leaf: {},
    keyed: {
      name: "locale",
      columns: {
        abstract: dbColumn(Schema.String, { column: "abstract", pg: "text", notNull: false }),
      },
    },
  },
  manifestation: {
    kind: "fact-scoped",
    columns: { isbn: dbColumn(Schema.String, { column: "isbn", pg: "text", notNull: false }) },
  },
  edition: { parent: "manifestation", leaf: {} },
  agent: {},
  person: { parent: "agent", leaf: {} },
  organisation: { parent: "agent", leaf: {} },
  collection: {
    columns: { name: dbColumn(Schema.String, { column: "name", pg: "text", notNull: true }) },
  },
  series: {
    parent: "collection",
    columns: {
      cadence: dbColumn(Schema.String, { column: "cadence", pg: "text", notNull: false }),
    },
  },
  volume: {
    parent: "series",
    leaf: { label: dbColumn(Schema.String, { column: "label", pg: "text", notNull: false }) },
  },
  supplement: {
    parent: "series",
    leaf: { label: dbColumn(Schema.String, { column: "label", pg: "text", notNull: false }) },
  },
  pamphlet: {
    parent: "collection",
    leaf: { label: dbColumn(Schema.String, { column: "label", pg: "text", notNull: false }) },
  },
  realm: {},
  party: {
    parent: "realm",
    columns: { handle: dbColumn(Schema.String, { column: "handle", pg: "text", notNull: true }) },
    leaf: {},
  },
  member: {
    parent: "party",
    leaf: { rank: dbColumn(Schema.Finite, { column: "rank", pg: "integer", notNull: false }) },
  },
  guild: {
    parent: "party",
    columns: { motto: dbColumn(Schema.String, { column: "motto", pg: "text", notNull: true }) },
  },
  band: {
    parent: "guild",
    leaf: { genre: dbColumn(Schema.String, { column: "genre", pg: "text", notNull: false }) },
  },
  artefact: {
    columns: {
      caption: dbColumn(Schema.String, { column: "caption", pg: "text", notNull: true }),
    },
  },
  printed: {
    parent: "artefact",
    columns: {
      pressRun: dbColumn(Schema.Finite, { column: "press_run", pg: "integer", notNull: false }),
    },
    leaf: {},
  },
  digital: {
    parent: "artefact",
    columns: {
      fileSize: dbColumn(Schema.Finite, { column: "file_size", pg: "integer", notNull: false }),
    },
    leaf: {},
  },
  ebook: {
    parent: ["printed", "digital"],
    leaf: { drm: dbColumn(Schema.String, { column: "drm", pg: "text", notNull: false }) },
  },
});

/** The tree's own Postgres schema, exported so drizzle-kit creates it. */
export const ontology = pgSchema("ontology");

/** Every table the tree derives, in the `ontology` schema. */
export const ontologyTables = makeTreeTables(ontologyTree, {
  schema: ontology,
  builders: ontologyBuilders,
  levels: {
    agent: { refinable: true },
    person: {
      stableColumns: { wikidataId: text("wikidata_id") },
      stableConstraints: (table: Record<string, ExtraConfigColumn>) =>
        Array.map(Array.filter([table.wikidataId], Predicate.isNotUndefined), (column) =>
          unique("person_wikidata_id_unique").on(column),
        ),
    },
    series: { stableColumns: { code: text("code") } },
    realm: { refinable: true },
    artefact: { refinable: true },
    member: { stableColumns: { badge: text("badge") } },
  },
  root: { pointers: ["live"] },
});

export const node = ontologyTables.root.identity;
export const nodeVersion = ontologyTables.root.version;
export const work = ontologyTables.levels.work.stable;
export const workVersion = ontologyTables.levels.work.version;
export const book = ontologyTables.levels.book.stable;
export const bookVersion = ontologyTables.levels.book.version;
export const essay = ontologyTables.levels.essay.stable;
export const essayVersion = ontologyTables.levels.essay.version;
export const manifestation = ontologyTables.levels.manifestation.stable;
export const manifestationVersion = ontologyTables.levels.manifestation.version;
export const manifestationIsbn = ontologyTables.facts.manifestation.isbn;
export const edition = ontologyTables.levels.edition.stable;
export const editionVersion = ontologyTables.levels.edition.version;
export const agent = ontologyTables.levels.agent.stable;
export const agentVersion = ontologyTables.levels.agent.version;
export const person = ontologyTables.levels.person.stable;
export const personVersion = ontologyTables.levels.person.version;
export const organisation = ontologyTables.levels.organisation.stable;
export const organisationVersion = ontologyTables.levels.organisation.version;
export const collection = ontologyTables.levels.collection.stable;
export const collectionVersion = ontologyTables.levels.collection.version;
export const series = ontologyTables.levels.series.stable;
export const seriesVersion = ontologyTables.levels.series.version;
export const volume = ontologyTables.levels.volume.stable;
export const volumeVersion = ontologyTables.levels.volume.version;
export const supplement = ontologyTables.levels.supplement.stable;
export const supplementVersion = ontologyTables.levels.supplement.version;
export const pamphlet = ontologyTables.levels.pamphlet.stable;
export const pamphletVersion = ontologyTables.levels.pamphlet.version;
export const realm = ontologyTables.levels.realm.stable;
export const realmVersion = ontologyTables.levels.realm.version;
export const party = ontologyTables.levels.party.stable;
export const partyVersion = ontologyTables.levels.party.version;
export const member = ontologyTables.levels.member.stable;
export const memberVersion = ontologyTables.levels.member.version;
export const guild = ontologyTables.levels.guild.stable;
export const guildVersion = ontologyTables.levels.guild.version;
export const band = ontologyTables.levels.band.stable;
export const bandVersion = ontologyTables.levels.band.version;
export const artefact = ontologyTables.levels.artefact.stable;
export const artefactVersion = ontologyTables.levels.artefact.version;
export const printed = ontologyTables.levels.printed.stable;
export const printedVersion = ontologyTables.levels.printed.version;
export const digital = ontologyTables.levels.digital.stable;
export const digitalVersion = ontologyTables.levels.digital.version;
export const ebook = ontologyTables.levels.ebook.stable;
export const ebookVersion = ontologyTables.levels.ebook.version;
export const essayLocale = ontologyTables.keyed.essay;
export const livePointer = ontologyTables.pointers.live;

/**
 * Every view the tree derives: a view per leaf, the `work`, `collection`,
 * `series`, `realm` and `artefact` branches (`collection` projecting each leaf's own `label`), essay's
 * locale view, and book's and essay's views at the `live` pointer.
 */
export const ontologyViews = makeTreeViews(ontologyTree, ontologyTables, {
  schema: ontology,
  branches: {
    work: true,
    collection: {
      project: (_leaf, columns) => ({ label: declared(columns, "label") }),
    },
    series: true,
    realm: true,
    artefact: true,
  },
  pointers: { live: ["book", "essay"] },
});

export const bookView = ontologyViews.leaves.book;
export const essayView = ontologyViews.leaves.essay;
export const editionView = ontologyViews.leaves.edition;
export const personView = ontologyViews.leaves.person;
export const organisationView = ontologyViews.leaves.organisation;
export const workView = ontologyViews.branches.work;
export const collectionView = ontologyViews.branches.collection;
export const seriesView = ontologyViews.branches.series;
export const volumeView = ontologyViews.leaves.volume;
export const supplementView = ontologyViews.leaves.supplement;
export const pamphletView = ontologyViews.leaves.pamphlet;
export const partyView = ontologyViews.leaves.party;
export const memberView = ontologyViews.leaves.member;
export const bandView = ontologyViews.leaves.band;
export const realmView = ontologyViews.branches.realm;
export const printedView = ontologyViews.leaves.printed;
export const digitalView = ontologyViews.leaves.digital;
export const ebookView = ontologyViews.leaves.ebook;
export const artefactView = ontologyViews.branches.artefact;
export const essayLocaleView = ontologyViews.keyed.essay;
export const bookLiveView = ontologyViews.pointers.live.leaves.book;
export const essayLiveView = ontologyViews.pointers.live.leaves.essay;
export const essayLocaleLiveView = ontologyViews.pointers.live.keyed.essay;
