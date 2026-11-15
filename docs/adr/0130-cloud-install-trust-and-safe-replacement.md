# ADR-0130: Cloud install trust and safe replacement

## Status

Accepted. Strengthens the integrity and identity constraints of ADR-0044 and
extends ADR-0116's tray/quit behaviour. The publisher-authenticity gap, the
elevated-install and Windows check-then-use gaps, and crash recovery noted below
are addressed by ADR-0138.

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
  to `api.github.com` only and stripped from every other hop. Every request's
  first URL, every pagination link, and every URL inside a fetched or cached
  catalog is also pinned to the suite repository (`SUITE_REPOSITORY` in
  `@lumacast/suite`): `/repos/IT-PSAPE/LumaCast/` on the API host and
  `/IT-PSAPE/LumaCast/releases/` on `github.com`. Only redirect hops, which
  GitHub chooses, are checked by host alone. A catalog with any URL off the
  list or in another repository is rejected whole as tampered. Update metadata must be for the release's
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
  - Either side uninspectable (`unsupported`: the signing tool is missing,
    errors or times out) is refused, never read as "unsigned". Cloud's own
    inspection is retried on the next install rather than remembered when it
    failed. Linux does not use this policy; its artifacts are always
    `unverified`.
  - Cloud unsigned (today): a signature that is present but invalid is always
    refused; a valid foreign signature is `signed`; no signature is
    `unverified` and still installs, shown as "Unverified publisher".
  Ad-hoc macOS signatures name no team and count as unsigned. The check runs
  on the staged bundle (macOS) or the installer (Windows) before anything is
  executed or replaced.
- **Rollback-safe replacement (macOS).** Stage, move the old bundle aside in
  the same directory (atomic), move the new one in, confirm it, then delete
  the backup; any failure restores the backup. The elevated path does the same
  inside one privileged script that first copies the staged bundle into a
  root-owned `0700` directory (`/private/var/root/lumacloud.*`), re-runs the
  bundle-id, `codesign`, team-identifier and `spctl` checks on that copy,
  installs from the copy, re-verifies the installed bundle and restores the
  backup on any failure before returning. (Superseded by ADR-0138: the script now copies the verified artifact itself,
  re-hashes it and extracts as root, so an unsigned artifact is pinned by its
  SHA-512 rather than by its bundle id.)
  Linux deb: a single `pkexec /bin/sh -c` script (values as positional
  arguments) copies the `.deb` into a root-owned temp dir, re-verifies SHA-512
  and the `Package` name on the copy, and runs `dpkg -i` on the copy only; the
  user-writable download is never read after the privilege boundary. Linux AppImage stages beside the target and
  renames into place, removing older versions only after the new regular file is
  confirmed. Discovery selects the newest valid AppImage compatible with the
  host architecture (preferring an architecture-specific name over a generic
  name at the same version), while an AppImage install reports the exact file
  it published even when a system deb remains preferred by general discovery.
  Install removes stale compatible files after publishing the new AppImage.
  Uninstall trashes all compatible AppImages for the app. Both operations check
  every compatible regular AppImage for a running process first.
  AppImage install checks its siblings within the adapter mutation as well, so
  a system deb preferred by general discovery cannot mask a running image.
  A partial removal fails the operation so the rescan shows the files left for
  a later retry. The deb path remains independent.
  Windows relies on the NSIS installer's own atomicity, running a private
  re-hashed copy (ADR-0138); an in-place NSIS install cannot be backed up by
  Cloud. A crash mid-replace on macOS user scope is recovered at the next launch
  from the replace journal (ADR-0138).
- **Running apps.** Replace and uninstall refuse to touch a running app and
  report "Quit it, then retry" with a Retry action. On Linux, that check covers
  all compatible same-app AppImages before any sibling is replaced or removed.
  For Type 2 AppImages, it checks the exact `APPIMAGE` value in environments
  for same-filesystem-UID processes visible in the current procfs namespace,
  because the payload may have exec'd from the temporary mount and the runtime
  resolves symlinks. Existing files use their canonical path; a not-yet-
  published install target uses the canonical install directory plus its
  validated basename. Unreadable or vanished PIDs are skipped, and exact-path
  `pgrep` checks both lexical and canonical spellings when procfs has no match
  or is unavailable.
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
Windows replacement has no Cloud-side rollback. Elevated macOS replacement
restores on any failed copy or failed verification inside the script; it cannot
undo anything after the script has returned.

### Decisions recorded with the wave-5 hardening

- **No quarantine attribute.** Cloud does not set `com.apple.quarantine` on
  downloaded macOS artifacts. Cloud itself runs `codesign` + `spctl` and the
  team match before anything is placed, which is stricter than the first-launch
  Gatekeeper prompt; quarantining would make a legitimately unsigned
  (`unverified`) app fail to launch with an unrelated Gatekeeper dialog.
- **Self-update publisher pin.** electron-builder writes the signing
  certificate's common name into `app-update.yml` as `publisherName` when the
  Windows build is signed, and `electron-updater` then verifies the downloaded
  update against it; no static value is configured because it comes from the
  certificate. macOS self-update verifies the code signature through Squirrel.
