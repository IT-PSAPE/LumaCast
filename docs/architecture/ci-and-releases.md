# CI and stable releases

The CI gate, release pipeline, and update feeds. Overview: [../ARCHITECTURE.md](../ARCHITECTURE.md).

## CI and stable releases

Linux validation runs the Electron launch smoke for every app and the end-to-end suites under Xvfb and configures the installed `chrome-sandbox` helper with root ownership and mode `4755`. Playwright browser diagnostics expose Electron startup failures in the CI log.

Cast has no runtime updater or update-check IPC/menu. Cloud alone initializes
`electron-updater` in packaged builds against `cloud-feed`, with automatic
downloading and installation disabled. Managed-app update discovery remains in
Cloud's release catalog (ADR-0116); app-isolated release feeds remain published
for metadata and existing shipped clients.

`.github/workflows/ci-validate.yml` owns the common read-only validation job for
all seven apps. The gating workflow `.github/workflows/ci.yml` (ADR-0047) calls it
directly for Stream, Soundboard, and Recast. Cast, Cloud, Flux, and Chord call
`ci-release.yml`, which reuses that validation job and owns the separate release
and native GPU jobs (ADR-0043). Validation-only callers need no publishing
permissions or release secrets. Per-app concurrency keeps unrelated apps
independent, and the validation logic is not duplicated.

Validation also fans out by platform. The `validate` job runs the full Linux
pipeline; `validate-platforms` runs `deps`, the provisioned Electron runtime,
typecheck, the app's scoped unit tests, the build, and the launch smoke on
`macos-14` and `windows-latest` for each selected app, so tests gated on
`process.platform` (native helpers, path semantics) execute instead of skipping
and a platform-specific build or startup failure shows up in the pull request
instead of at release time. Lint, architecture, the Cast native-addon tests, and
the end-to-end suites stay Linux-only (they need xvfb or are platform-neutral),
and the result still flows through the single `CI result` status. The Linux
end-to-end step runs under xvfb for Cast (Playwright), Flux, and every app that
declares an `e2e:ci` script in its own `package.json` (`tool/ci/run.mjs`
discovers it, so adding a script needs no workflow change). The `launch` step
(`tool/ci/launch-smoke.mjs`) runs for every app: it starts the built app with
the app's own Electron and a throwaway profile, then asserts the process is
alive, a first window appears, its renderer paints, and no renderer crashes in
a short settle period. End-to-end suites follow it: Cast's Playwright run,
Flux's `npm run e2e --workspace apps/flux`, and `npm run e2e:ci` for any app
that declares that script (Stream and Chord). All of these run in the Linux job
under `xvfb-run`; the validate job installs Xvfb for every app.
Every job sets `timeout-minutes`, and third-party actions are pinned by commit
SHA with the tag in a comment. The gate's `detect` job also checks the ADR index
and warns when the tracked prebuilt NDI addon predates its native sources.
Every ADR must state a recognised status (Accepted, Superseded, Proposed,
Rejected, Deprecated, Draft or Implemented): `tool/adr-index.mjs` rejects a
record without one, and groups the generated index by app.

Release signing is warning-only by owner decision: absent Apple or Windows
secrets produce an annotated warning and unsigned artifacts, and the release
notes name the unsigned platforms. Signing never fails a release.

- **Gate.** `tool/ci/affected-apps.mjs` derives the app-to-package graph from
  the workspaces' static `@lumacast/*` imports and declared dependencies, closed
  transitively. A change under `apps/<app>` or `tests/apps/<app>` selects that
  app; a change under `packages/<pkg>` or `tests/packages/<pkg>` selects every
  app that consumes the package; shared tooling (root manifests and
  configuration, `tool/`, `scripts/`, `tests/tool/`, `.github/`) selects every
  app; documentation selects none; anything unclassified selects every app. A
  push diffs from the last successful push run on the branch (so a failed app is
  retried by the next push), a pull request from its base, and a manual run
  takes an `apps` input (`all`, `affected`, or a list) and an opt-in `release`
  input (ADR-0048).
- **Required result.** `tool/ci/check-results.mjs` checks the detector's exact
  selection against the caller-job results. Every selected app must succeed;
  a skipped or missing selected job fails the summary. Documentation-only
  changes may select no apps.
- **Local parity.** `tool/ci/run.mjs` is the validation step CI executes and the
  command a developer runs (`npm run ci -- --app <app>`, `npm run ci:affected`):
  typecheck, lint, architecture checks, unit tests scoped to the app and its
  packages, Cast's native NDI tests, the app build, and (with `--e2e`) the
  Electron launch smoke plus the app's end-to-end suite where it has one.
  A local selection runs the union of its Vitest targets once, while keeping
  app-specific checks separate. Use `--dry-run` to inspect the commands without
  running them, for example `npm run ci -- --app cast --app stream --dry-run`.
  `.nvmrc` pins the Node version CI uses.
- **Repository guards.** The shared `architecture` step also runs
  `npm run check:repo-root` (no source or media files tracked at the repository
  root) and `npm run check:paths` (the `@lumacast/*` tables in
  `tsconfig.base.json`, `tsconfig.json` and `vitest.config.ts` are generated
  from `packages/` by `npm run sync:paths`; app tsconfigs that repeat the table
  must list the same packages).
- **Lint.** `npm run lint` is syntactic ESLint over the whole repository with
  zero warnings allowed. Two typescript-eslint rules, `no-floating-promises` and
  `no-misused-promises`, are type-aware and apply only to main-process, IPC and
  trust-boundary code (`apps/*/main`, `packages/desktop|protocol|persistence-sqlite|engine`,
  `tool`), which keeps the whole run near 45 seconds. `apps/flux/main` is
  excluded until its five findings are fixed (tracked by the TODO in
  `eslint.config.mjs`). React code (`apps/*/renderer`, `packages/ui`,
  `packages/canvas`) also gets the `eslint-plugin-jsx-a11y` recommended rules, and
  importing `@base-ui/*` is an error outside `packages/ui` (apps use
  `@lumacast/ui`). `package.json` overrides the plugin's ESLint peer range to the
  installed ESLint 10, which the plugin has not yet declared.
- **Coverage.** `npm run test:coverage` runs the whole Vitest suite with the v8
  provider (`@vitest/coverage-v8`) and writes `coverage/` (gitignored):
  `text-summary`, `json-summary` and an HTML report. Measured source is
  `apps/*/{main,renderer,preload,shared}` and `packages/*/src`; untested files
  count against their area. `tool/ci/coverage-report.mjs` prints one row per
  `apps/<name>` and `packages/<name>` area. Thresholds are a ratchet: each area's
  lines, statements, functions and branches sit three points below its value on
  2026-11-12 (per-area globs in `vitest.config.ts`), and the repo-wide floor is
  `COVERAGE_FLOOR` in `tool/ci/coverage-report.mjs` (Vitest does not apply a
  global threshold to files an area glob already covers). A regression fails the
  run; when an area improves, raise its numbers, never lower them. Thresholds only
  make sense over the whole suite, so coverage is never scoped to an app: the
  `coverage` job in `ci.yml` runs `node tool/ci/run.mjs --all --only coverage`
  whenever any app is selected, is part of the `CI result` summary, and uploads
  `coverage-summary.json` as the `coverage-summary` artifact. Locally,
  `npm run ci -- --app <app> --coverage` swaps that app's scoped unit step for the
  same whole-suite run. Coverage runs raise the Vitest timeout to 30 seconds
  because v8 instrumentation slows the real-tree architecture scans.

- **Trigger.** Pull requests stop after validation. Publishing remains limited
  to Cast, Cloud, Flux, and Chord, independently of which apps validate. The
  reusable validation job exposes that release eligibility through
  `isReleaseApp` in `tool/release-version.mjs`; the release detector requires it
  for both pushes and manual dispatches. A `main` push releases an eligible app
  only when that app's own manifest version (`apps/<app>/package.json`) is a
  stable semantic version strictly greater than its baseline; an unchanged
  version ends after validation. A manual dispatch is CI-only unless its
  `release` input is checked; on `main` it then releases each selected app's
  manifest version without a baseline increase, still skipping a published
  version and refusing one older than the highest published release
  (ADR-0048). Prereleases are not generated.
- **Baseline.** The baseline is `apps/<app>/package.json` as it stood before the
  push. Cast moved out of the repository root, so while the migration is in
  flight its pushes fall back to the previous root `package.json` version and
  keep releasing normally. Cloud and Flux have no such history: with no
  baseline, a first push validates and publishes nothing. The current version
  must also exceed the highest already published `<app>-v<version>` release, so
  a delayed or reverted push cannot hand the latest slot to an old version.
- **Version release.** Immutable, tagged `<app>-v<version>`, and carrying the
  installers. It is assembled as a draft and published in one request, so a
  partially uploaded release is never visible to an updater. All four release
  apps share the Windows/macOS/Linux packaging matrix; signing is optional when
  secrets are absent. Only Cast builds the native NDI addon.
- **Update feed.** A permanent `<app>-feed` release carries generic updater
  metadata only. Its installer URLs are absolute and point at the immutable
  `<app>-v<version>` release that produced them. Each selected app pipeline on
  `main` checks its feed, including eligible manual runs, so a failed update can
  heal without republishing installers. The feed job drops channel files the
  release no longer produces, so a feed can never serve two versions.
- **Latest slot.** Only a Cast version release is published with
  `make_latest=true`. That is the legacy bridge: only legacy shipped Cast
  versions (`provider: github`) resolve the repository's latest release, which
  is always a Cast release. All four release apps use `provider: generic`
  against their own `<app>-feed` release; Cloud, Flux, Chord, and every feed
  release are published with `make_latest=false`, so their updates can never
  resolve against a Cast release.

Cast's identity is unchanged by the move: product name `LumaCast`, app id
`com.lumacast.app`. Flux is a new app; Cloud is the suite manager described
below (ADR-0044).
