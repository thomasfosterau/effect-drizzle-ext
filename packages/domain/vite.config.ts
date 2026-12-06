import { defineConfig, type TestUserConfig } from "vite-plus";
import manifest from "./package.json" with { type: "json" };
import { packageConfig } from "../../vite.package.ts";

/** As in packages/pg/vite.config.ts. */
const cacheInputs = [
  { auto: true },
  "!node_modules/**",
  { pattern: "!node_modules/**", base: "workspace" as const },
  { pattern: "pnpm-lock.yaml", base: "workspace" as const },
];

/** The unit-test config: this package's tests, without the PostgreSQL ones. */
const test: TestUserConfig = {
  include: ["tests/**/*.test.ts"],
  // `tests/integration/` runs under the root `test:integration` task.
  exclude: ["**/node_modules/**", "**/dist/**", "tests/integration/**"],
  testTimeout: 30_000,
};
if (process.env.VITEST_MAX_WORKERS) test.maxWorkers = Number(process.env.VITEST_MAX_WORKERS);

export default defineConfig({ ...packageConfig(cacheInputs, manifest), test });
