# Contributing

## Workflow

- The main branch is `trunk`. Branch off it and open a pull request into it; squash-merge with a conventional prefix (`feat:`, `fix:`, `docs:`, `chore:`). Rebase onto `origin/trunk`; never merge `trunk` into your branch.
- Open a draft PR early.
- File an issue for anything out of scope rather than fixing it in passing or leaving a TODO. Keep issue bodies evergreen: edit the body as understanding improves.
- Dependabot keeps dependencies current (see [Dependencies](#dependencies)).

## Toolchain

[Vite+](https://viteplus.dev) (`vp`) manages Node and pnpm and runs every task; use `vp exec <bin>`, not `npx`. `vp install` installs dependencies, the git hooks and, through `prepare`, the Effect-patched `tsc` and oxlint. A dev container (`.devcontainer/`) provides the same toolchain plus Docker for the integration suite.

| Command | What it does |
| --- | --- |
| `vp check` | Format (Oxfmt) and lint (Oxlint with the Effect presets, type-aware) |
| `vp run check` | Type gate: every package's `tsc`, plus `tests/dist-consumer` against the emitted declarations |
| `vp run -r test:unit` | Unit tests; `vp run -r test:coverage` adds the per-package thresholds |
| `vp run test:integration` | pg's integration suite on a fresh database: `PG*` → local server, else a Testcontainers `pgvector/pgvector:pg17`; an explicit `DATABASE_URL_TEST` / `DATABASE_URL` is used as-is |
| `vp run -r build` | `vp pack` → each package's `dist/` |
| `vp run docgen` | Type-checks and runs every JSDoc `@example` |
| `vp run ci` | Everything CI runs, in order |
| `vp test run tests/x.test.ts` | One test file, from inside its package |

[Fallow](https://docs.fallow.tools) reports dead code, boundaries, complexity and duplication; use it to polish your work, not as dogma. The pre-commit hook ([.vite-hooks/pre-commit](../.vite-hooks/pre-commit)) runs `vp staged` and then `vp run fallow:audit`, which refreshes the coverage map and fails only on findings your change introduces against `origin/trunk`. Before deleting "unused" code, trace it: `vp exec fallow dead-code --trace <file>:<export>`.

## Coding guidelines

- **Effect.** Use Effect v4 idioms throughout and prefer Effect's own modules (`Option`, `Array`, `Match`, `Schema`, `effect/sql`, …) over hand-rolled equivalents; convert existing code where practical. Exceptions: non-Effect APIs adapted at the edge (Drizzle, driver config) and hot paths where measurement shows plain code is needed. Read the installed `node_modules/effect` (it ships `AGENTS.md` and `ai-docs/`) rather than guessing at an API. A reusable effectful function is `Effect.fn("Namespace.name")`, named after the module's public namespace, so every call is a span; a hot internal is `Effect.fnUntraced`. Expected failures stay typed: `Effect.die` / `orDie` only for a proven-impossible state, such as a row whose shape this library alone fixes (a hash, a version) failing its decode. A row decoded with a schema the consumer supplies is not one: append-only and write-once rows outlive schema changes, so its decode failure is typed. Errors are `Schema.TaggedError` classes; module-load failures (table derivation) are thrown `DerivationError`, since no runtime exists yet.
- **Absence is `Option`**; optional members are `?: T`. The exception is config handed to Drizzle or `@effect/sql-pg`, which stays `?: T | undefined` because both read `undefined` as "not supplied".
- **Packages** depend on each other through their `exports`, in one direction: core ← pg (enforced by fallow's boundaries). No application vocabulary. Each package's `AGENTS.md` states its invariants.
- **Exports** follow Effect v4's layout: `index.ts` re-exports PascalCase module namespaces (`export * as Query from "./Query.ts"`), and each module is also importable through a PascalCase subpath (`./Query`). Implementation detail lives in `src/internal/` (camelCase) and is never a subpath. A root that must stay free of a peer (core's Drizzle-free root, pg's optional `drizzle-kit`) re-exports only the modules that keep it so.
- **Lint.** Fix findings in code. No inline disables; a site that genuinely can't take the fix gets a scoped override in `vite.config.ts` with its reason.
- **Comments.** A file-level comment only for real context, under 50 words. Doc comments where they add to IntelliSense, not restating the signature; every `@example` must compile and run under `vp run docgen`. Inline comments only for the non-obvious. No references to issues, PRs or history.
- **Tests** follow the shared [testing policy](https://github.com/thomasfosterau/create/blob/trunk/docs/testing.md) and import from `vite-plus/test`; Effect tests use `@effect/vitest`'s `it.effect`. Test logic and edge cases, not what the type system or a lint enforces. Don't lower coverage thresholds.

## Before pushing

Run `vp run ci`, or one at a time: `vp check`, `vp run check`, `vp run -r test:coverage`, `vp run test:integration` (PostgreSQL or Docker), `vp run -r build`, `vp run docgen`, `pnpm audit --audit-level high` (network). Say in the PR body which couldn't run.

CI ([ci.yml](../.github/workflows/ci.yml)) runs `vp run ci` on Node `lts` and `vp run ci:node` (the suites and builds) on `latest`, against a PostgreSQL service container, with no secrets; the dev container builds only when its inputs change. Workflows pin each action to a full commit SHA with its version in a comment (`uses: actions/checkout@<sha> # v7.0.1`); Dependabot updates both. `uvx zizmor --offline .github` audits the workflows.

## Dependencies

Dependabot ([dependabot.yml](../.github/dependabot.yml)) opens `@thomasfosterau/*` updates daily and every other update weekly, on Wednesday morning Melbourne time: the named runtime sets (`effect` and the like) each in one PR, and every other development dependency in the single `toolchain` group. Security updates skip the schedule and open as soon as an advisory lands, one PR each. Vite+ selects Node.js from `.node-version` (the current LTS major, moved by hand; Dependabot rejects the `lts` alias and stops updating npm packages) and pnpm from `packageManager`; pnpm's own switching is off (`runtimeOnFail` / `pmOnFail`), so one version of each is installed and used. `packageManager` also pins pnpm with the SHA-512 of its `pnpm` npm tarball, and Vite+ fails on a mismatch. From pnpm 12 the executable is in the `@pnpm/exe.*` platform package, which the pin does not cover: Vite+ checks that against the registry's `dist.integrity`. After changing the version, print the new pin with `vp pm view pnpm@<v> dist.integrity | cut -d- -f2 | base64 -d | od -An -v -tx1 | tr -d ' \n'` and write it as `pnpm@<v>+sha512.<hex>`.

Every external version lives in the `pnpm-workspace.yaml` catalog; package.json files use `catalog:`, `catalog:peers` or `workspace:`. After editing the catalog, run `vp install` and commit `pnpm-lock.yaml`.

Dependabot groups the sets that must move together (toolchain, effect, drizzle), but can't make the toolchain moves below: make them in a PR from a new branch started from its PR's head (never push to a `dependabot/*` branch, which stops it rebasing), and Dependabot closes its own PR once yours merges. For a toolchain update: run `vp dlx --package=vite-plus@<v> vp migrate --no-interactive` to re-pin `vite` and `vitest`, then drop any `minimumReleaseAgeExclude` entries it adds; move `typescript` / `@typescript/native` only to a pair the new `@effect/tsgo` supports (see the catalog comment).

## Changesets

Every change to a published package's behaviour or its `.d.ts` (doc comments included, as a `patch`) needs a changeset: `vp exec changeset`. Docs-, CI- and tooling-only changes need none. Never version or publish by hand: the Release workflow opens the `chore: version packages` PR, then isolates build/pack, npm OIDC publishing, and tagging in separate jobs. `vp run release:dry-run` shows what a local release would publish; see [PUBLISHING.md](PUBLISHING.md).

All packages version together: `.changeset/config.json` puts every `@thomasfosterau/*` package in one `fixed` group, so each release gives them all the same version. A package marked `private` is left out until it is made public, then joins at the group's version.

A changeset names either the private domain package or published packages, never both in one file: `changeset version` rejects a mixed changeset, and the Release workflow is where that would first show. `vp run check:changesets` (the first step of `vp run ci`) checks this, along with changesets naming a package that doesn't exist. A private package's changeset waits in `.changeset/` until the package is made public; the Release workflow ignores it when choosing whether to version or publish.
