# Release and signing setup

[CI](../.github/workflows/ci.yml) selects affected apps on pull requests and
pushes to `main`. A manual run accepts `all`, `affected`, or a comma-separated
list of apps. All four use [shared validation](../.github/workflows/ci-validate.yml).
All four use the [publishing workflow](../.github/workflows/ci-release.yml).

## Validation

After installing dependencies, run `npm run ci -- --app cast --e2e` to
reproduce Cast validation. This opens Electron and runs the browser test.

- Linux checks types, lint, architecture, scoped unit tests, the app build,
  and startup with an isolated profile. Cast also checks NDI and Playwright.
- macOS and Windows repeat typechecking, unit tests, the build, and startup.
- The coverage job measures all workspaces together and verifies portable playback.
- The Cast release workflow builds the native addon on all three platforms
  and checks IOSurface transfer on macOS.

Electron 44 installs its binary lazily when required. CI explicitly prepares the
selected app's runtime before native or end-to-end checks; Linux sandbox setup
uses the helper beside that verified binary, including app-local npm layouts.
Locally, `node tool/ci/run.mjs --app cast --only runtime` prepares just the runtime.
Native, launch and end-to-end selections include this prerequisite automatically.

The required CI result rejects failed detection, missing application jobs, and
any selected app whose validation did not succeed. Skipped jobs are accepted
only for apps that were not selected. Stream's OS audio helpers and Zoom SDK
integrations require their separate platform checks; this shared validation
does not exercise real capture devices or provider sessions.

For release-enabled apps, a push to `main` can publish when the manifest
`apps/<app>/package.json#version` is a stable release version strictly greater
than its baseline (the same file before the push). Flux may additionally carry
a numeric build revision (`major.minor.patch+<number>`).

- An unchanged version stops after validation.
- A missing baseline never auto-releases. Cloud, Flux and Recast have no history,
  so their first push cannot publish. Cast falls back to the previous root
  `package.json` version left by the repository-to-apps migration.
- A downgrade or prerelease string fails the gate.
- The current version must also exceed the highest already published
  `<app>-v<version>` release. A delayed or reverted push older than the maximum
  fails instead of handing the latest slot or feed to an old version.
- An already published `<app>-v<version>` tag is a no-op for installers; the
  feed job still runs so it can heal.
- A manual dispatch is CI-only unless `release` is checked. On `main`, that
  request may publish an unpublished version without a baseline increase;
  it still refuses versions older than the highest published release.
- Uncheck `macos` on that dispatch to publish for Windows and Linux when no
  macOS runner is available. The macOS checks and installers are left out, the
  release notes say so, and the feed keeps the previous macOS version. A
  published release cannot be extended, so macOS follows with the next version.
  Until then LumaCloud on macOS lists the version but cannot install it. A run
  still waiting for a macOS runner holds the app's release queue; cancel it first.

There is no prerelease workflow; prerelease versions fail the gate.

## Releases and feeds

Release-enabled apps publish from the same `IT-PSAPE/LumaCast` repository:

- Each version release is an immutable `<app>-v<version>` tag carrying raw
  installers and raw `latest*.yml` updater metadata.
- Each app owns one permanent `<app>-feed` release carrying rewritten metadata
  only. Every artifact URL is rewritten to an absolute URL on the immutable
  version release that produced it. Installers live in the version release.
- Only Cast takes the repository latest slot (`--latest=true`), preserving the
  legacy Cast GitHub updater. Cloud, Flux, Recast, and every feed release publish with
  `--latest=false`.
- The feed only moves forward. Its guard requires a published version release
  and refuses any incoming version below the highest version the feed serves.
  A partial upload that splits channel files heals by republishing the known
  version (same-version repair), never by downgrade.
- Version releases are assembled as drafts, uploaded, then published once, so a
  partial upload is never visible. The first feed is likewise created as a
  draft, uploaded, then published, so no empty visible feed ever appears.

LumaCloud reads this same release list through the GitHub Releases API to
offer installs, updates, and downgrades of every app. A version is
installable only when its `<app>-v<version>` (or legacy Cast `v<version>`)
release is published, not a draft or prerelease, and carries `latest*.yml`.
Feed releases are never installable from Cloud.

## Build matrix

All four apps use Electron `44.10.2`; macOS builds require macOS 13 or newer.
The runtime requires 64-bit Windows 10 or newer, or a 64-bit Linux distribution
supported by both Chromium and its vendor. Electron 44 removes Windows `ia32`
and Linux `armv7l`; the existing x64 release matrix is unaffected. See the
[versioned platform policy](https://github.com/electron/electron/blob/v44.10.2/README.md#platform-support).
Keep every app's exact Electron dependency and Flux's explicit builder runtime
pin aligned with the root lockfile. Resolve test binaries from the app's
manifest so npm hoisting cannot select another app's runtime.

Release-enabled apps package Windows, macOS, and Linux. The workflow pins
Node.js through `.nvmrc` and runs electron-builder with `--win`, `--mac`, or
`--linux`. Cast packages from its app directory after preparing its Stream resources.

| Runner | Output | Architecture |
| --- | --- | --- |
| `windows-latest` | NSIS installer | x64 |
| `macos-15` | DMG and ZIP | Runner architecture |
| `ubuntu-latest` | AppImage and DEB | x64 |

Each platform uploads its installer, archive, blockmap, and `latest*.yml`
metadata under an app-specific artifact name (`release-<app>-<platform>`). The
version job combines them into one `<app>-v<version>` release.

### Cast Stream resources

Cast requires approved release bundles. Create a ZIP for each runner platform
and architecture, review its redistribution rights, then pin its SHA-256 in
repository variables. The ZIP root contains the following files.

| Path | Contents |
| --- | --- |
| `bundle.json` | `{"format":1,"platform":"darwin","arch":"arm64"}`, matching the runner and target |
| `ffmpeg/bin/ffmpeg` or `ffmpeg/bin/ffmpeg.exe` | LGPL FFmpeg with SRT and RIST output, AAC, and the platform encoders checked by `prepare-media-engine.mjs` |
| `ffmpeg/bin/*.dll` | Windows shared-build DLLs, if applicable |
| `ffmpeg/third-party/NOTICE.md` and `COPYING.LGPL` | Notices and applicable license for the exact build |
| `ffmpeg/third-party/corresponding-source.tar.gz` and `build-materials.tar.gz` | Complete corresponding source and build materials for the exact binary and its dependencies |
| `zoom-sdk/SDK/` | Windows x64 SDK root containing `h`, `lib/sdk.lib`, and `bin`, or the complete macOS `ZoomSDK` directory including companion frameworks and helpers |
| `zoom-sdk/Plugins/ZoomAudioDevice.driver` | macOS audio plug-in from the same SDK |
| `zoom-sdk/OSS-LICENSE.pdf` | Zoom SDK notices approved for redistribution |

Use the Luma Suite Meeting SDK downloads from Zoom Marketplace. Preserve
macOS framework symlinks in the ZIP. Windows and macOS require native SDKs.
The Linux x64 SDK archive may be retained under `zoom-sdk/` in private build
inputs. It is excluded from installers because the Linux SDK lacks the
Production Studio sender interface used here. macOS FFmpeg must link only system libraries. Linux x64
FFmpeg must link only the base C/C++ runtime, and the build checks its
dependencies with `readelf`. Build against a compatible Linux baseline.
Application audio and Zoom are unavailable on Linux. The release script builds
the audio helper and Zoom addon on supported platforms using the native toolchain.

Configure these repository variables before releasing Cast.

- `CAST_WINDOWS_BUNDLE_URL`, `CAST_MACOS_BUNDLE_URL`, `CAST_LINUX_BUNDLE_URL`
  contain HTTPS ZIP URLs.
- `CAST_WINDOWS_BUNDLE_SHA256`, `CAST_MACOS_BUNDLE_SHA256`,
  `CAST_LINUX_BUNDLE_SHA256` contain the corresponding 64-character digests.
- `LUMACAST_GOOGLE_CLIENT_ID` is the public Google Desktop app client ID.
- `LUMACAST_YOUTUBE_TOKEN_ORIGIN` is the trusted HTTPS origin of the YouTube
  token service, without a path, credentials, query or fragment. Cast CI
  checks this value on all three platforms before downloading build inputs.
- `LUMACAST_ZOOM_PUBLIC_CLIENT_ID` is the public Zoom client ID for
  Windows and macOS builds. Its Marketplace app needs the scopes
  `meeting:read:list_meetings`, `meeting:read:meeting`,
  `meeting:write:meeting`, `meeting:update:meeting`, `user:read:user` and
  `user:read:zak`. Add a scope there before releasing a build that asks for it.

For GitHub assets, use the API URL
`https://api.github.com/repos/OWNER/REPO/releases/assets/ID`. The workflow
uses its own token for this repository. Draft assets require the packaging
job's `contents: write` permission. Checkout does not persist credentials,
and the preparation script removes the token before running native builds.
Set `CAST_RELEASE_BUNDLE_TOKEN` only
for a separate private repository, with read access to its release assets.
Keep SDK archives private. Never publish the build-input draft or attach
these ZIPs to a public release. Keep OAuth client secrets out of the build.

### YouTube sign-in

The current Google client requires a credential for code exchange and refresh.
Deploy [the token handler](../tool/youtube-sign-in/api/token.ts) separately on a
Luma-controlled HTTPS origin with a Fetch-compatible runtime. Bind
`LUMACAST_GOOGLE_CLIENT_ID` to the same public ID as the installer and
`LUMACAST_GOOGLE_CLIENT_SECRET` to its matching server secret. Route
`POST /youtube/token` directly to the handler. Disable request and response
body logging and caching, and rate-limit the route. It handles authorization
codes, PKCE verifiers, access tokens and refresh tokens.

For Vercel, deploy only `tool/youtube-sign-in` as a separate project with
the two bindings marked sensitive in Production. The included rewrite serves
the handler at `/youtube/token`. Limit POST requests to 60 per IP per minute
in the project firewall. Never deploy the workspace or upload a local env file.

Set the public origin in GitHub Actions before building Cast. Changing the
origin requires a new build. For direct local sign-in, set the matching ID and
secret in the ignored root `.env.local` for development or preview. A runtime
credential takes precedence and is sent only to Google.

To check a packaged build, set the same public client ID and origin and run
`node tool/ci/packaged-youtube.mjs <path-to-executable>`. This sends a deliberately
invalid code to the service, then uses local fixtures to test channel lookup,
encrypted storage, token refresh and scheduled streams in a temporary profile.

Check Settings → Channels after connecting a test account. Confirm the channel
appears, then verify scheduled streams still load after token refresh. Opening
DevTools can prompt a blocked local workspace discovery request. The callback
page needs no network access.

### Manual preparation

For a manual preparation run, leave publishing unchecked.

- Select `cast` and `cast_resources=build-engines` to compile Windows and Linux FFmpeg from
  [pinned sources](../tool/release/ffmpeg/BUILD.md). The job uploads only
  the media engine and its source and build materials for bundle assembly.
- Select `cast,cloud,flux,recast` and `cast_resources=package` to check their installers
  on all three platforms without signing, uploading or publishing them.

For a local package, export the public IDs and `CAST_RELEASE_BUNDLE_SHA256`,
then set exactly one of `CAST_RELEASE_BUNDLE_URL` or
`CAST_RELEASE_BUNDLE_PATH` to the approved ZIP. Run
`npm run build:ndi-native`, then `npm run dist:mac --workspace apps/cast` or
the matching `dist:win` or `dist:linux` command on the target platform.
Windows needs the .NET 8 SDK and
Visual Studio build tools, macOS needs Xcode command line tools, and Linux
needs `binutils`. Packaging checks the copied resources before creating
installers. Missing configuration, mismatched checksums or architecture,
unsupported FFmpeg features, and missing resources fail the release.
Windows preserves the approved FFmpeg executable's original bytes during
signing so the packaged checksum remains verifiable. The app and installer
retain their configured signing behavior.

The default Windows FFmpeg download used by the media engine preparation
script does not include the full corresponding source package. Do not
distribute it until the applicable LGPL materials are provided. Cast releases
use the approved bundle instead.

Only Cast builds the native NDI addon (`npm run build:ndi-native`). Installer
names and the Cast product ID (`com.lumacast.app`, `LumaCast-<version>-<mac|win|linux>.<ext>`)
are unchanged.

The NDI native module loads the NDI runtime dynamically on the installed machine.
A missing runtime disables NDI output without preventing the application from starting.

The feed job needs Node.js plus `npm ci` because `tool/release-feed.mjs` parses
YAML with `js-yaml`, which is a root devDependency.

## Repository permissions

The reusable workflow defaults to `contents: read` and grants `contents: write`
only to the version-release and feed jobs. Each release-enabled app wrapper grants
`contents: write` on its reusable-call job and passes `secrets: inherit` so
optional signing secrets reach packaging. The repository-level default may remain read-only.

Check the current setting with:

```bash
gh api repos/:owner/:repo/actions/permissions/workflow \
  --jq '{default_workflow_permissions, can_approve_pull_request_reviews}'
```

## macOS signing and notarization

Configure these repository secrets for a signed and notarized macOS release
(all apps share the same formula; secrets are optional):

```bash
gh secret set APPLE_CSC_LINK
gh secret set APPLE_CSC_KEY_PASSWORD
gh secret set APPLE_ID
gh secret set APPLE_APP_SPECIFIC_PASSWORD
gh secret set APPLE_TEAM_ID
```

Without them, the workflow produces unsigned macOS artifacts, emits a CI warning, and the release notes flag macOS as unsigned. The release still publishes.

## Windows signing

Configure these repository secrets for signed Windows installers (same formula
for all apps; secrets are optional):

```bash
gh secret set WIN_CSC_LINK
gh secret set WIN_CSC_KEY_PASSWORD
```

Without them, the workflow produces unsigned Windows artifacts, emits a CI warning, and the release notes flag Windows as unsigned. The release still publishes. Linux artifacts are unsigned.

## Cloud trust policy and signing parity

LumaCloud's own signature is the trust anchor for everything it installs. While Cloud
ships unsigned, managed apps install with an information icon saying they are not signed yet.
**Once Cloud ships signed, the policy flips with no code change:**

- Every managed app (Cast, Flux) must be signed by
  the **same Apple Developer team** (macOS) and the **same Windows
  publisher** (certificate common name), and macOS builds must be
  **notarized**. A Developer ID build that is not notarized is refused by
  Gatekeeper's `spctl` assessment.
- Anything else is refused at install time: a different team or publisher, an
  unsigned download, an invalid signature, or a signature Cloud cannot check.
  Cloud also refuses to install if it cannot read its own signature.
- Signing secrets are per workflow and optional, so one app released without
  them (or with a different certificate) will not install from a signed Cloud.
  Before enabling signing on Cloud, confirm every app's workflow has the
  same `APPLE_*` and `WIN_CSC_*` secrets, then release every app once signed.

Cloud's self-update feed pins the Windows publisher automatically:
electron-builder writes the signing certificate's common name into the feed
config as `publisherName`, and `electron-updater` rejects an update signed by
anyone else.

## Signed release manifest (pinned key)

Cloud can prove a release is yours, without code-signing certificates, with an
Ed25519 key you hold.
Every version release then carries two extra assets:

- `suite-manifest.json`: schema, app id, version, tag, `keyId`, and every asset's
  name, size and SHA-512 (base64), plus the digest of each `latest*.yml`.
- `suite-manifest.json.sig`: the base64 Ed25519 signature of the exact manifest
  bytes.

CI signs in the release job (`node tool/release/sign-manifest.mjs`) from the
secret `SUITE_MANIFEST_SIGNING_KEY` (PKCS8 PEM). Without the secret the step
warns and the release publishes without a manifest, matching the other signing
steps.

### Owner setup (two commands)

```bash
# 1. Create the keypair. The private key goes where you choose (outside the
#    repository, or an ignored *.pem path); the script prints the public entry.
node tool/release/generate-manifest-key.mjs ~/keys/lumacast-suite-manifest.pem

# 2. Store the private key as the repository secret.
gh secret set SUITE_MANIFEST_SIGNING_KEY < ~/keys/lumacast-suite-manifest.pem
```

Then paste the printed line (`{ id: '...', publicKey: '...' },`) into
`TRUSTED_MANIFEST_KEYS` in `apps/cloud/main/trust-keys.ts`. Back the private key
up offline; it never goes in the repository (`*.pem` and `*.key` are ignored).

### Turning enforcement on

While `TRUSTED_MANIFEST_KEYS` is empty, Cloud behaves as before. Once it lists a
key, Cloud requires a valid manifest for every install, update and downgrade of
every app, and for its own update, and fails closed with "Release signature
missing or invalid". So, in this order:

1. Set the secret (above) and release every managed app once, so each has a
   signed manifest. Check a release carries `suite-manifest.json` and
   `suite-manifest.json.sig`.
2. Release Cloud itself signed, then ship the Cloud build that embeds the key.
   Older releases without a manifest stop installing from that build.

### Key rotation

Add the new entry to `TRUSTED_MANIFEST_KEYS` beside the old one and ship Cloud.
Replace the secret with the new private key so new releases are signed with it
(the `keyId` in each manifest picks the matching entry). Remove the old entry
only when no release you still want installable was signed with it.

## Cutting a release

Bump the calling app's manifest without creating a local tag:

```bash
npm version patch --workspace apps/cast --no-git-tag-version
```

Commit and merge the version increase into `main`. The pipeline creates the
`<app>-v<version>` tag and GitHub Release after validation and packaging succeed.
Do not create or push a release tag manually.

Monitor the run with:

```bash
gh run watch
```

If a release run fails after the version reaches `main`, fix the failure and
rerun the original workflow. A rerun never rebuilds an already published
version; it only heals the `<app>-feed` from the published release.

## How LumaCloud recognises an installed app

LumaCloud never goes by an app's name or folder, because other programs can share
them: the retired "Recast" of April 2026 (`com.recast.app`, 0.1.0 to 0.1.4) is
not today's Recast. `packages/suite/src/registry.ts` lists what it checks:

| Platform | Identity | Comes from |
| --- | --- | --- |
| macOS | Bundle identifier | `appId` |
| Windows | Uninstall registry key, a UUID | `appId`, as long as `nsis.guid` is not set |
| Linux deb | Package name and `Homepage` | `deb.packageName` and `homepage` in package.json |
| Linux AppImage | File name | `artifactName`, with or without `${arch}` |

Every published build already carries these. Changing one makes LumaCloud lose
sight of existing installs, so `tests/packages/suite/identities.test.ts` fails
when a build file and the registry differ. If a homepage has to change, add the
new one to `debHomepages` and keep the old.

## Auto-update

LumaCloud owns runtime update checks. Cast has no updater, startup check, or
manual update-check menu. Cloud discovers managed-app versions through the
release catalog and uses `electron-updater` against `cloud-feed` for itself.
Its background checks only notify; downloads and installations require explicit
user action. An interrupted app download continues where it stopped, also
after a restart, and is deleted when it is cancelled or a week old. Cloud self-updates on macOS require a properly signed build.
Keep each app's `<app>-feed` metadata publishing: release discovery and older
shipped clients still use it.
