/**
 * `@thomasfosterau/effect-domain` on PostgreSQL over effect-drizzle-ext, as
 * one namespace per module.
 *
 * @module index
 */

/** An aggregate's repository on one leaf of a version chain. */
export * as ChainRepository from "./ChainRepository.ts";

/** The tables effect-domain's `SqlDomainStore` keeps an Alchemy Domain model's records in. */
export * as DomainStore from "./DomainStore.ts";

/** A rooted aggregate's repository over its ontology tree: refinement as a chain move, open statements as documents. */
export * as InstanceRepository from "./InstanceRepository.ts";

/** The level tree of one aggregate of an ontology, for `makeTreeTables`. */
export * as OntologyTree from "./OntologyTree.ts";

/** The kernel's `Outbox` over effect-drizzle-ext-pg's outbox table. */
export * as Outbox from "./Outbox.ts";

/** The kernel's reads compiled to SQL over an ontology tree's views. */
export * as Reads from "./Reads.ts";

/** The kernel's `Transaction` over `transact`. */
export * as Transaction from "./Transaction.ts";
