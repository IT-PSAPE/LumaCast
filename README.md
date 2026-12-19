# LumaCast suite

Seven Electron apps share TypeScript packages in one npm workspace. The
[architecture map](docs/ARCHITECTURE.md) lists ownership and process boundaries.

## Setup

Use the Node version in `.nvmrc` and the npm version declared in `package.json`.

```sh
nvm use
npx --yes npm@11.21.2 ci
npm run dev:cast
```

The install applies Chord's MediaBunny patch. If you skipped install scripts,
run `npm run postinstall` before starting Chord. Development launchers prepare
each app's pinned Electron runtime.

## Choose an app

Use `npm run dev:<app>` to start an app and `npm run build:<app>` to build it.
`npm run dev` starts Cast. `npm run build` builds all seven.

| App | Local guide |
| --- | --- |
| `cast` | [Presentations, NDI, and embedded Stream](apps/cast/README.md) · [Keyboard shortcuts](docs/keyboard-shortcuts.md) |
| `stream` | [Live production, recording, and streaming](apps/stream/README.md) |
| `cloud` | [App installation and updates](docs/release-setup.md#cloud-trust-policy-and-signing-parity) |
| `chord` | [Lyric videos](apps/chord/README.md) |
| `flux` | [Photo editing](apps/flux/README.md) |
| `soundboard` | [Audio clips](apps/soundboard/README.md) |
| `recast` | [File conversion](apps/recast/README.md) |

### Cast preview and native output

Run `npm run build:cast` then `npm run preview:browser` for a read-only
loopback preview. It uses a temporary database copy. Pass
`-- --db <file> --user-data-dir <directory>` to select a project.

For NDI, install the platform runtime and run `npm run build:ndi-native`.
See [native setup](packages/ndi-native/README.md) for toolchain requirements.

## Verification

### Headless checks

```sh
npm test
npm run ci -- --app cast --only unit
npm run typecheck
npm run lint
npm run ci -- --all --only architecture
```

`npm test` runs Vitest under Node, with jsdom for component interactions.
The scoped command includes shared dependencies and tool checks.
`npm run test:coverage` measures all app and package sources and writes
reports under `coverage/`. The [coverage check](tool/ci/coverage-report.mjs)
enforces 65% line and 40% branch coverage on selected critical files. Across
all sources the minimums are 9% lines, 8% statements, 6% functions and 5%
branches. The suite samples workflows. Large parts of the UI and hardware
integrations remain outside it.

`npm run test:ndi-native` builds and checks the native addon separately.

### Checks that launch applications

`npm run ci -- --app cast --e2e` builds and launches Cast with a temporary
profile, then exercises the renderer with Playwright. Other apps get the
startup check. `npm run test:e2e` builds Cast and runs the browser and Electron
flows. The Electron flow needs a display and uses an isolated library.
Use `--dry-run` with the CI command to inspect the plan.

## Design status

Compare the [design file](https://www.figma.com/design/plhkgQi0U9oPrKLNnRoiea)
with the current implementation in `packages/ui` and the consuming app.
A status describes a difference. It does not authorize a change.

| Status | Meaning |
| --- | --- |
| Synced | Design and implementation agree. |
| Design ahead | The design shows a change the app lacks. |
| Code ahead | The app has behavior the design omits. |
| Not in code | The design has no matching implementation. |

## Releases

CI selects affected apps. Cast, Cloud, Chord, and Flux can publish when their
workspace version increases on `main`. See [release setup](docs/release-setup.md)
for signing, Stream resources, and updater feeds. Use the root lockfile for
all workspaces.
