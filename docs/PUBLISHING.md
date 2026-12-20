# Publishing

[Changesets](https://github.com/changesets/changesets) manages versions and changelogs; publishing is npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC) from the protected `release` environment. There is no `NPM_TOKEN`.

## Release flow

1. A PR with a changeset merges into `trunk`.
2. The Release workflow ([release.yml](../.github/workflows/release.yml)) opens or updates the `chore: version packages` PR (`vp run changeset:version`) and assigns it to the owner.
3. Merging that PR runs three isolated jobs:
   - **Build** (`contents: read`, no `id-token`) installs with `--ignore-scripts` and no cache, runs the existing build/dist checks, and uses `changesets/action/pack` to emit tarballs plus `publish-plan.json` with SHA-256 integrity metadata. It publishes nothing unless the commit is the merge of the `chore: version packages` PR.
   - **Publish** (the protected `release` environment, `contents: read` and `id-token: write`) installs nothing, downloads the artifact into a fresh temporary directory, verifies every tarball and its package name/version, then publishes those exact tarballs with `vp pm publish --ignore-scripts`.
   - **Tag** (`contents: write`, no `id-token`) runs only after publishing succeeds and pushes the Changesets tags and GitHub releases.

`vp run release:dry-run` builds and lists what `vp pm publish` would publish, without publishing or tagging. Under trusted publishing pnpm attaches provenance on its own for a public repository.

The release jobs install with `--ignore-scripts`, set `pnpm_config_verify_deps_before_run: "false"` and use no cache, so no dependency script or cached artefact reaches a job holding `id-token: write`. The build needs no `prepare`: the Effect patch only adds diagnostics.

## One-time owner setup

1. Settings → Actions → General: allow GitHub Actions to create and approve pull requests.
2. Settings → Environments → `release`: deployments restricted to `trunk`; the owner as a required reviewer.
3. On npmjs.com, for each of `@thomasfosterau/effect-drizzle-ext` and `-pg`: Settings → Trusted Publisher → GitHub Actions, repository `thomasfosterau/effect-drizzle-ext`, workflow `release.yml`, environment `release`. npm offers the binding only for an existing package, so a first publish is by hand, from a clean `trunk` as `thomasfosterau`: `vp install --frozen-lockfile`, `vp run release:dry-run`, then `vp run release`, then `git push origin --tags` (never from a package directory).
