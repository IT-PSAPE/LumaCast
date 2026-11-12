# ADR-0138: Signed release manifest, pinned trust key, and replace recovery

## Status

Accepted. Extends ADR-0130 (install trust and safe replacement), whose
"integrity, not publisher" gap this closes without code-signing certificates.

## Date

2026-11-12

## Context

ADR-0130 left one honest hole: the SHA-512 Cloud verifies comes from the
`latest*.yml` in the same release as the bytes, so anyone who controls the
release (a stolen token, a compromised CI secret, push access) controls both.
That is code execution on every managed install, and root on Linux through
`pkexec dpkg -i`. Cloud's own update arrives over the same feed, so the trust
anchor could be swapped too. Code-signing certificates are not available yet
(owner decision: signing stays warning-only), so the only authenticity check
that does not depend on one is a signature from a key only the owner holds,
verified against a public key shipped inside Cloud.

Two smaller defects were open beside it: the macOS elevated install of an
unsigned artifact re-checked only the bundle id (attacker-controlled) on the
root copy, and Windows ran the verified installer from the user-writable
downloads folder; and a crash between moving the old app aside and placing the
new one left a hidden backup and no app, with nothing to put it back.

## Decision

### Signed release manifest

CI writes `suite-manifest.json` into every version release, and signs the exact
file bytes with Ed25519 into `suite-manifest.json.sig` (base64, 64-byte
signature), using `node:crypto` only (`tool/release/manifest.mjs`,
`tool/release/sign-manifest.mjs`, the "Sign release manifest" step in
`ci-release.yml`). The key is the PKCS8 PEM in the repository secret
`SUITE_MANIFEST_SIGNING_KEY`. Without the secret the step warns and the release
publishes without a manifest (the owner's warning-only policy is unchanged).

```json
{
  "schema": 1,
  "app": "cast",
  "version": "0.12.0",
  "tag": "cast-v0.12.0",
  "keyId": "<first 16 hex of sha256(SPKI DER)>",
  "generatedAt": "2026-11-12T00:00:00.000Z",
  "assets": [{ "name": "LumaCast-0.12.0-arm64-mac.zip", "size": 123, "sha512": "<base64>" }],
  "metadata": { "latest-mac.yml": "<base64 sha512 of the file as published>" }
}
```

`assets` lists every release asset except the manifest and signature;
`metadata` repeats the `latest*.yml` digests. The shape is parsed strictly by
`parseReleaseManifest` in `@lumacast/suite`; the signature is verified in the
Cloud main process (`apps/cloud/main/suite/manifest-verify.ts`).

### Pinned public keys and rotation

`apps/cloud/main/trust-keys.ts` lists `{ id, publicKey }` entries (Ed25519 SPKI
DER, base64). The manifest names its `keyId` (the only field read before the
signature is checked); an unknown id is refused. Rotation: add the new key next
to the old one, ship Cloud, sign new releases with the new key, and drop the old
entry once no supported release uses it.

### Enforcement

- **No key listed (today):** nothing changes. Installs rely on `latest*.yml`
  exactly as ADR-0130 describes.
- **At least one key listed:** every catalog install, update, downgrade and
  reinstall requires a valid manifest signature. The manifest must be this
  release's own (app, version, tag), `latest-<os>.yml` must hash to the signed
  digest, and the selected artifact's name, size and SHA-512 must equal the
  signed entry; the download then verifies against the signed values. Any
  failure stops before a byte is downloaded and surfaces as
  "Release signature missing or invalid: ..." (failure cause `signature`).
- **Cloud's own update** applies the same rule: the feed's files must match the
  version's signed manifest before the update is offered or downloaded, and the
  downloaded installer is re-hashed against the manifest on arrival and again
  immediately before `quitAndInstall`.

### Closing the remaining check-then-use gaps

- **macOS, elevated:** the privileged script copies the verified *artifact*
  (zip or dmg) into the root-owned directory, re-hashes it there, extracts as
  root, and runs every identity check on that extraction. An unsigned artifact is
  now pinned by its SHA-512, not by its bundle id.
- **Windows:** the verified installer is copied into a private
  `staging-<app>-*` directory (restricted to the current user with `icacls`,
  best effort), re-hashed there against the verified digest, Authenticode-checked
  there and executed from there; the downloads copy is never run. The directory
  is removed afterwards and swept at startup.

### Crash recovery

The user-scope macOS swap writes a replace-journal entry
(`<userData>/replace-journal.json`) before it moves the old bundle aside and
clears it after commit or rollback. The cross-volume fallback copies into a
sibling `.X.app.incoming-*` directory and renames it into place, so the target
is only ever absent or a complete bundle. At startup, before any operation, the
adapter's `recover()` finishes or undoes each journaled replacement (target
absent: restore the backup; target a valid bundle: drop the backup) and sweeps
orphan `.X.app.backup-*` / `.incoming-*` in the install roots. Entries pointing
outside the install roots, or folders that need administrator rights, are
reported and left alone. Recovery outcomes go to the log.

## Consequences

- The day a key is listed, a stolen release token or CI secret is no longer
  enough to ship code to users; the private key is. Releases published without a
  manifest stop installing, so every managed app must be re-released (or
  re-signed) first. `docs/release-setup.md` carries the owner steps.
- Losing the private key means no release can be signed for the embedded key;
  keep an offline backup and rotate through a second listed key.
- The first Cloud build that embeds a key cannot verify its own update unless
  that update's release is signed; ship a signed release before enabling.
- Same-user malware that can already write Cloud's trust-keys source or the
  running binary is out of scope; this defends the release channel.
- Windows still has no Cloud-side rollback for a failed in-place NSIS install
  (unchanged from ADR-0130), and a system-scope macOS backup that needs
  administrator rights is reported at startup, not repaired.
