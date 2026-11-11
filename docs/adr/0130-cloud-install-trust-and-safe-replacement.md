# ADR-0130: Cloud install trust and safe replacement

## Status

Accepted. Strengthens the integrity and identity constraints of ADR-0044 and
extends ADR-0116's tray/quit behaviour.

## Date

2026-11-11

## Context

A review of LumaCloud found that the SHA-512 it verifies proves only that a
download matches the `latest*.yml` published in the same release, not who
published it. The metadata URL, the asset URLs, and pagination links were all
followed without a host check, and the GitHub token was sent with them.
Replacing an installed app trashed or deleted the old bundle before the new
one was in place, quit during an install allowed a flat 250 ms, and uninstall
trusted a Spotlight hit or a registry substring match.

Releases are not code signed yet, so a hard "must be signed" rule would
brick every install today.

## Decision

- **Network allowlist.** Only https on `api.github.com`, `github.com`,
  `objects.githubusercontent.com`, and `release-assets.githubusercontent.com`.
  Redirects are followed by hand and each hop checked. `Authorization` is sent
  to `api.github.com` only and stripped from every other hop. Pagination links
  must be on the API host. A catalog (fetched or cached) with any URL off the
  list is rejected whole as tampered. Update metadata must be for the release's
  own version, and artifact names must be one plain path segment, confined to
  Cloud's per-app download directory.
- **OS signature verification, enforced when Cloud is signed.** The trust
  anchor is Cloud's own signature, read through the platform adapter:
  macOS `codesign --verify --deep --strict` + `spctl --assess` on the staged
  `.app` and its `TeamIdentifier`; Windows `Get-AuthenticodeSignature` (status
  `Valid`, publisher common name). Linux has no OS signing, so AppImage/deb
  are always reported unverified (a deb's `Package` field must still match the
  app). Policy:
  - Cloud validly signed: the artifact must be validly signed by the same team
    or publisher, otherwise it is refused (fail closed, including when the
    check cannot run).
  - Cloud unsigned (today): a signature that is present but invalid is always
    refused; a valid foreign signature is `signed`; no signature is
    `unverified` and still installs, shown as "Unverified publisher".
  Ad-hoc macOS signatures name no team and count as unsigned. The check runs
  on the staged bundle (macOS) or the installer (Windows) before anything is
  executed or replaced.
- **Rollback-safe replacement (macOS).** Stage, move the old bundle aside in
  the same directory (atomic), move the new one in, confirm it, then delete
  the backup; any failure restores the backup. The elevated path does the same
  inside one privileged script. Linux AppImage stages beside the target and
  renames into place, removing older versions only after the new one is
  confirmed. Windows relies on the NSIS installer's own atomicity; an
  in-place NSIS install cannot be backed up by Cloud.
- **Running apps.** Replace and uninstall refuse to touch a running app and
  report "Quit it, then retry" with a Retry action.
- **Uninstall confinement.** macOS: the bundle must sit under an install root
  and its `Info.plist` must carry the exact bundle id (read at removal time),
  for every scope including `unknown`; Spotlight hits and recorded locations
  outside the roots are ignored. Windows: registry entries match by display
  name only (no substring on paths); the uninstall command is parsed into file
  and arguments, must be an `.exe` inside the install directory, and that
  directory must be under an expected root.
- **Quit.** Quitting while an operation is verifying, installing, or removing
  asks the user ("Quit after it finishes" / "Cancel"); downloads and queued
  work are cancelled. Startup sweeps interrupted `.part` files, `staging-*`
  directories, and installers older than seven days.
- **Renderer.** One store owns the bridge subscriptions, cached data, and
  admissions; screens read it by selector. Operation transitions are announced
  through a polite live region; failures show their cause with Retry and Open
  logs; an offline banner appears when connectivity drops.

## Consequences

Today's releases still install, with an honest "Unverified publisher" label.
The moment Cloud itself ships signed, every managed install becomes
signature-gated with no further code change; releases must then be signed
with the same Apple team / Windows publisher or Cloud will refuse them.
A Developer ID signed build that is not notarized is refused by `spctl`.
Windows replacement has no Cloud-side rollback. Elevated macOS replacement can
restore on a failed copy but not after the privileged script has returned.
