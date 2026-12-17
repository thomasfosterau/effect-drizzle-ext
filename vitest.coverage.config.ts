/**
 * The root `test:coverage` run: every unit suite under one Istanbul map, which
 * `fallow audit` reads. Separate from vite.config.ts, whose `test` block is
 * the integration run. It measures and never gates: Vitest reads `coverage`
 * only from this root config, so the packages' thresholds apply only to their
 * own `test:coverage` task, which `ci` runs.
 */

import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    projects: [
      "packages/core/vite.config.ts",
      "packages/pg/vite.config.ts",
      "packages/domain/vite.config.ts",
    ],
    coverage: {
      provider: "istanbul",
      reporter: ["text-summary", "json"],
      reportsDirectory: "./coverage",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.d.ts"],
    },
  },
});
