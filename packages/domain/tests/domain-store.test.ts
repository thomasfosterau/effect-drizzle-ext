/**
 * The store's tables under the names and keys effect-domain's
 * `SqlDomainStore` queries.
 *
 * @module packages/domain/tests/domain-store
 */
import { DomainStore } from "@thomasfosterau/effect-drizzle-ext-domain";
import { getTableConfig, pgSchema } from "drizzle-orm/pg-core";
import * as Record from "effect/Record";
import { describe, expect, it } from "vite-plus/test";

const keysOf = (options?: DomainStore.Options) =>
  Record.map(DomainStore.makeTables(options), (table) => {
    const { name, schema, primaryKeys } = getTableConfig(table);

    return [schema, name, primaryKeys.flatMap(({ columns }) => columns.map((each) => each.name))];
  });

describe("makeTables", () => {
  it("keys each table by its address", () => {
    const address = ["model", "source", "stream_key"];
    expect(keysOf()).toEqual({
      streams: [undefined, "effect_domain_streams", address],
      entries: [undefined, "effect_domain_entries", [...address, "seq"]],
      receipts: [undefined, "effect_domain_receipts", [...address, "command_id"]],
      consumers: [undefined, "effect_domain_consumers", ["model", "consumer"]],
    });
  });

  it("puts them in a schema, under a prefix", () => {
    expect(keysOf({ schema: pgSchema("domain"), prefix: "store_" }).streams.slice(0, 2)).toEqual([
      "domain",
      "store_streams",
    ]);
  });
});
