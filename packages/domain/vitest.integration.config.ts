import { defineProject } from "vite-plus";

/**
 * This package's slice of the integration suite, a vitest project the root
 * `test:integration` task lists. The root's global setup provisions the
 * database and applies `tests/fixtures/migrations`. Run just this slice with
 * `--project domain-integration`.
 */
export default defineProject({
  test: {
    name: "domain-integration",
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
