// The macOS platform adapter: `.app` bundles under /Applications (system) or
// ~/Applications (user), installed from a zipped bundle or a DMG, discovered
// by reading Contents/Info.plist and falling back to Spotlight (`mdfind`)
// when neither well-known location has the bundle.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { SUITE_APP_IDS, suiteApp, type InstalledApp, type SuiteAppDescriptor, type SuiteAppId } from '@lumacast/suite';
import type { ArtifactVerification, InstallScope } from '../../shared/desktop-api';
import {
  AppRunningError,
  PermissionDeclinedError,
  RECORD_SCOPES,
  type InstallRequest,
  type PlatformAdapter,
  type PlatformAdapterDeps,
  type PlatformEnv,
  type RecoveryAction,
  type UninstallRequest,
} from './adapter';
import { readInfoPlist } from './info-plist';
import { assertInside, assertInsideAny, assertNotSelf } from './safety';
import {
  createSignatureTrust,
  inspectMacBundle,
  type SignatureTrust,
} from './signature';
import { removeUserDataDir, updaterCacheDirs, userDataDirCandidates } from './user-data-names';

function installLocations(env: PlatformEnv): Record<InstallScope, string> {
  return {
    system: '/Applications',
    user: path.posix.join(env.homeDir, 'Applications'),
  };
}

/** POSIX single-quotes a value for use inside a shell command string. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Escapes a shell command string for embedding inside an AppleScript string literal. */
function escapeForAppleScript(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function runElevated(deps: PlatformAdapterDeps, shellCommand: string, signal?: AbortSignal): Promise<void> {
  const script = `do shell script "${escapeForAppleScript(shellCommand)}" with administrator privileges`;
  const result = await deps.exec('osascript', ['-e', script], { signal });
  // -128: the user cancelled the password prompt.
  if (result.code !== 0 && result.stderr.includes('(-128)')) throw new PermissionDeclinedError();
  if (result.code !== 0) {
    throw new Error(`Elevated operation failed (${result.code}): ${result.stderr}`);
  }
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Which install root `bundlePath` sits under, or null when it is under neither. */
function scopeForPath(env: PlatformEnv, bundlePath: string): 'user' | 'system' | null {
  const locations = installLocations(env);
  for (const scope of ['user', 'system'] as const) {
    try {
      assertInside(locations[scope], bundlePath);
      return scope;
    } catch {
      // not under this root
    }
  }
  return null;
}

async function readBundleAt(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  bundlePath: string,
  scope: InstalledApp['scope'],
): Promise<InstalledApp | null> {
  const exists = await deps.fs.exists(bundlePath);
  if (!exists) {
    return null;
  }
  let xml: string;
  try {
    xml = await deps.fs.readFile(path.posix.join(bundlePath, 'Contents', 'Info.plist'));
  } catch {
    // Without its Info.plist a bundle neither runs nor says which app it is.
    // It is not installed, so the user is offered a fresh install.
    return null;
  }
  const plist = readInfoPlist(xml);
  if (plist.bundleId !== app.bundleId) {
    // A foreign bundle happens to sit at the expected path name; never trust
    // it just because the directory name matched.
    return null;
  }
  return {
    app: app.id,
    version: plist.shortVersion ?? plist.version ?? '',
    location: bundlePath,
    scope,
  };
}

async function discover(deps: PlatformAdapterDeps, app: SuiteAppDescriptor): Promise<InstalledApp | null> {
  // The recorded location goes first, but is re-verified like any other
  // candidate (bundle present, bundle id matches); a deleted bundle falls
  // through to the normal search.
  if (deps.records) {
    for (const scope of RECORD_SCOPES) {
      const record = deps.records.get(app.id, scope);
      if (!record) continue;
      // A record file is user-writable data: a location outside the install
      // roots is never trusted, whatever bundle id it claims.
      if (!scopeForPath(deps.env, record.location)) continue;
      const found = await readBundleAt(deps, app, record.location, scope);
      if (found) return found;
    }
  }

  const locations = installLocations(deps.env);
  const bundleName = app.mac.bundleName;

  const fromUser = await readBundleAt(deps, app, path.posix.join(locations.user, bundleName), 'user');
  if (fromUser) {
    return fromUser;
  }
  const fromSystem = await readBundleAt(deps, app, path.posix.join(locations.system, bundleName), 'system');
  if (fromSystem) {
    return fromSystem;
  }

  // Neither well-known location has it (a custom folder under an install
  // root, e.g.) — ask Spotlight's metadata index for bundles registered under
  // this id. A hit is only accepted when it lies under an install root and
  // its Info.plist carries the exact bundle id; Spotlight can index any
  // volume or download folder, and nothing outside the roots is ever managed.
  const result = await deps.exec('mdfind', [`kMDItemCFBundleIdentifier == "${app.bundleId}"`]);
  if (result.code !== 0) {
    return null;
  }
  const candidates = result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.app'));
  for (const candidate of candidates) {
    const scope = scopeForPath(deps.env, candidate);
    if (!scope) continue;
    const found = await readBundleAt(deps, app, candidate, scope);
    if (found) return found;
  }
  return null;
}

async function findAppBundle(deps: PlatformAdapterDeps, dir: string): Promise<string> {
  const entries = await deps.fs.readDir(dir);
  const match = entries.find((entry) => entry.endsWith('.app'));
  if (!match) {
    throw new Error(`No .app bundle found in ${dir}`);
  }
  return path.posix.join(dir, match);
}

async function extractZip(
  deps: PlatformAdapterDeps,
  artifactPath: string,
  stagingDir: string,
  signal?: AbortSignal,
): Promise<string> {
  const result = await deps.exec('ditto', ['-x', '-k', artifactPath, stagingDir], { signal });
  if (result.code !== 0) {
    throw new Error(`ditto extract failed (${result.code}): ${result.stderr}`);
  }
  return findAppBundle(deps, stagingDir);
}

async function extractDmg(
  deps: PlatformAdapterDeps,
  artifactPath: string,
  stagingDir: string,
  signal?: AbortSignal,
): Promise<string> {
  const mountPoint = path.posix.join(stagingDir, 'mount');
  await deps.fs.mkdir(mountPoint);
  const attach = await deps.exec(
    'hdiutil',
    ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, artifactPath],
    { signal },
  );
  if (attach.code !== 0) {
    throw new Error(`hdiutil attach failed (${attach.code}): ${attach.stderr}`);
  }
  try {
    const mountedName = (await deps.fs.readDir(mountPoint)).find((entry) => entry.endsWith('.app'));
    if (!mountedName) {
      throw new Error(`No .app bundle found in ${artifactPath}`);
    }
    const copyDir = path.posix.join(stagingDir, 'app');
    await deps.fs.mkdir(copyDir);
    const stagedAppPath = path.posix.join(copyDir, mountedName);
    const copyResult = await deps.exec('ditto', [path.posix.join(mountPoint, mountedName), stagedAppPath], {
      signal,
    });
    if (copyResult.code !== 0) {
      throw new Error(`ditto copy from dmg failed (${copyResult.code}): ${copyResult.stderr}`);
    }
    return stagedAppPath;
  } finally {
    await deps.exec('hdiutil', ['detach', mountPoint]).catch(() => undefined);
  }
}

function randomSuffix(): string {
  return randomUUID().slice(0, 8);
}

/** Root-owned scratch space for the elevated copy (0700 via mktemp). */
const ELEVATED_SCRATCH_ROOT = '/private/var/root';

/**
 * The privileged shell script for a system-scope install. Nothing the user can
 * write is trusted past the privilege boundary: the verified ARTIFACT (zip or
 * dmg) is copied into a root-owned directory, its SHA-512 is re-checked there,
 * and the bundle is extracted as root from that copy. Every identity check then
 * runs on the root-extracted bundle, so an unsigned artifact is pinned by its
 * hash rather than by an attacker-controlled bundle id.
 */
export function elevatedSwapScript(options: {
  artifactPath: string;
  artifactKind: 'mac-zip' | 'mac-dmg';
  /** base64 SHA-512 of the artifact, as the signed manifest / latest*.yml records it. */
  sha512: string;
  targetPath: string;
  backupPath: string;
  /** The bundle in the way is another program: it stays at `backupPath`. */
  keepBackup?: boolean;
  bundleName: string;
  bundleId: string;
  verification: ArtifactVerification;
}): string {
  const q = shellQuote;
  const { artifactPath, artifactKind, sha512, targetPath, backupPath, bundleName, bundleId, verification } = options;
  const sha512Hex = Buffer.from(sha512, 'base64').toString('hex');
  const copy = `"$S"/${q(bundleName)}`;
  const plistId = (bundle: string): string =>
    `[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' ${bundle}/Contents/Info.plist)" = ${q(bundleId)} ]`;
  const identityChecks = (bundle: string): string[] => {
    const checks = [plistId(bundle)];
    if (verification.signer) {
      checks.push(
        `/usr/bin/codesign --verify --deep --strict ${bundle}`,
        `[ "$(/usr/bin/codesign -dv --verbose=2 ${bundle} 2>&1 | sed -n 's/^TeamIdentifier=//p')" = ${q(verification.signer)} ]`,
      );
    }
    return checks;
  };
  const extract =
    artifactKind === 'mac-zip'
      ? [
          `/usr/bin/ditto -x -k "$S"/artifact "$S"/x || exit 1`,
          `for A in "$S"/x/*.app; do break; done`,
          `[ -d "$A" ] || exit 1`,
          `/bin/mv "$A" ${copy} || exit 1`,
        ]
      : [
          `/bin/mkdir "$S"/mnt || exit 1`,
          `/usr/bin/hdiutil attach -nobrowse -readonly -mountpoint "$S"/mnt "$S"/artifact || exit 1`,
          `for A in "$S"/mnt/*.app; do break; done`,
          `[ -d "$A" ] && /usr/bin/ditto "$A" ${copy} || exit 1`,
          `/usr/bin/hdiutil detach "$S"/mnt || exit 1`,
        ];
  const lines = [
    `S=$(/usr/bin/mktemp -d ${q(`${ELEVATED_SCRATCH_ROOT}/lumacloud.XXXXXXXX`)}) || exit 1`,
    artifactKind === 'mac-dmg'
      ? `trap '/usr/bin/hdiutil detach "$S"/mnt >/dev/null 2>&1; rm -rf "$S"' EXIT`
      : `trap 'rm -rf "$S"' EXIT`,
    `/bin/cp ${q(artifactPath)} "$S"/artifact || exit 1`,
    `[ "$(/usr/bin/shasum -a 512 "$S"/artifact | /usr/bin/cut -d' ' -f1)" = ${q(sha512Hex)} ] || exit 1`,
    ...extract,
    ...identityChecks(copy).map((check) => `${check} || exit 1`),
    ...(verification.signer ? [`/usr/sbin/spctl --assess --type execute ${copy} || exit 1`] : []),
    `if [ -e ${q(targetPath)} ]; then mv ${q(targetPath)} ${q(backupPath)} || exit 1; fi`,
    `if ditto ${copy} ${q(targetPath)} && ${identityChecks(q(targetPath)).join(' && ')}; then ${options.keepBackup ? ':' : `rm -rf ${q(backupPath)}`}; ` +
      `else rm -rf ${q(targetPath)}; if [ -e ${q(backupPath)} ]; then mv ${q(backupPath)} ${q(targetPath)}; fi; exit 1; fi`,
  ];
  return lines.join('; ');
}

/**
 * Another program can sit where this app goes: the retired "Recast"
 * (com.recast.app) is also Recast.app. LumaCloud does not own it, so it is never
 * deleted but renamed beside the new app. Returns its new path, or null when
 * there is nothing to keep.
 */
async function foreignBundlePath(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, targetPath: string): Promise<string | null> {
  if (!(await deps.fs.exists(targetPath))) return null;
  let version = 'old';
  try {
    const plist = readInfoPlist(await deps.fs.readFile(path.posix.join(targetPath, 'Contents', 'Info.plist')));
    if (plist.bundleId === app.bundleId) return null;
    if (/^[\w.+-]+$/.test(plist.shortVersion ?? '')) version = plist.shortVersion!;
  } catch {
    // Unreadable: a broken copy of this app when LumaCloud put it there, else unknown.
    if (RECORD_SCOPES.some((scope) => deps.records?.get(app.id, scope)?.location === targetPath)) return null;
  }
  if (await isRunning(deps, targetPath)) throw new AppRunningError(app.productName);
  const name = `${app.productName} ${version}`;
  const directory = path.posix.dirname(targetPath);
  const kept = path.posix.join(directory, `${name}.app`);
  return (await deps.fs.exists(kept)) ? path.posix.join(directory, `${name} ${randomSuffix()}.app`) : kept;
}

interface Swap {
  /** Drops the backup once the new bundle has been confirmed. */
  commit: () => Promise<void>;
  /** Puts the previous bundle (if any) back and removes the new one. */
  rollback: () => Promise<void>;
}

/**
 * Replaces `targetPath` with the staged bundle without ever leaving the user
 * with neither: the old bundle is renamed aside (same directory, so the
 * rename is atomic), the staged bundle is moved in, and a failure at any step
 * restores the old bundle. The backup survives until `commit()`, so the
 * caller can still roll back after verifying the result.
 */
async function swapIntoPlace(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  source: { stagedAppPath: string; artifactPath: string; artifactKind: 'mac-zip' | 'mac-dmg'; sha512: string },
  targetDir: string,
  targetPath: string,
  bundleName: string,
  expected: { bundleId: string; verification: ArtifactVerification },
  signal?: AbortSignal,
): Promise<Swap> {
  const suffix = randomSuffix();
  const foreignPath = await foreignBundlePath(deps, app, targetPath);
  const backupPath = foreignPath ?? path.posix.join(targetDir, `.${bundleName}.backup-${suffix}`);
  const incomingPath = path.posix.join(targetDir, `.${bundleName}.incoming-${suffix}`);
  assertInside(targetDir, backupPath);
  assertInside(targetDir, incomingPath);

  if (!(await deps.fs.writable(targetDir))) {
    // Elevated: one script does the whole job as root, because everything
    // checked in the user-writable staging dir can be swapped before root
    // reads it (the admin prompt alone gives a same-user process ample time).
    // The script copies the verified ARTIFACT into a root-owned 0700 directory,
    // re-hashes it, extracts as root, re-runs the identity checks on THAT
    // extraction, swaps it in, verifies the installed bundle, and restores the
    // previous bundle on any failure — all before it returns, since nothing
    // can be rolled back once the prompt is gone. A non-zero exit means the
    // previous bundle is back in place.
    await runElevated(
      deps,
      elevatedSwapScript({
        artifactPath: source.artifactPath,
        artifactKind: source.artifactKind,
        sha512: source.sha512,
        targetPath,
        backupPath,
        keepBackup: foreignPath !== null,
        bundleName,
        ...expected,
      }),
      signal,
    );
    return { commit: async () => undefined, rollback: async () => undefined };
  }

  const hadPrevious = await deps.fs.exists(targetPath);
  const journalId = randomUUID();
  if (hadPrevious) {
    // Written BEFORE the old bundle moves: if Cloud dies from here to the
    // commit, the next launch completes or rolls back from this entry. Another
    // program needs none: it already sits under the name it keeps.
    if (!foreignPath) await deps.journal?.begin({ id: journalId, app: app.id, targetPath, backupPath, startedAt: new Date().toISOString() });
    await deps.fs.rename(targetPath, backupPath);
  }

  const restore = async (): Promise<void> => {
    await deps.fs.remove(targetPath).catch(() => undefined);
    if (hadPrevious) {
      try {
        await deps.fs.rename(backupPath, targetPath);
      } catch (error) {
        throw new Error(
          `Could not restore the previous ${bundleName}; it is preserved at ${backupPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
      await deps.journal?.end(journalId);
    }
  };

  try {
    try {
      await deps.fs.rename(source.stagedAppPath, targetPath);
    } catch {
      // Cross-volume rename (EXDEV — staging on a different filesystem than
      // the target) can't move; copy into a sibling directory and rename that
      // into place, so the target is only ever absent or complete (recovery
      // relies on it), then drop the staging copy.
      try {
        const copyResult = await deps.exec('ditto', [source.stagedAppPath, incomingPath], { signal });
        if (copyResult.code !== 0) {
          throw new Error(`ditto place failed (${copyResult.code}): ${copyResult.stderr}`);
        }
        await deps.fs.rename(incomingPath, targetPath);
      } finally {
        await deps.fs.remove(incomingPath).catch(() => undefined);
      }
      await deps.fs.remove(source.stagedAppPath);
    }
  } catch (error) {
    await restore();
    throw error;
  }

  return {
    commit: async () => {
      if (hadPrevious && !foreignPath) {
        await deps.fs.remove(backupPath).catch(() => undefined);
        await deps.journal?.end(journalId);
      }
    },
    rollback: restore,
  };
}

async function install(
  deps: PlatformAdapterDeps,
  trust: SignatureTrust,
  request: InstallRequest,
): Promise<InstalledApp> {
  const { app, artifact, artifactPath, scope, signal, onStage } = request;
  assertNotSelf(app);
  if (artifact.kind !== 'mac-zip' && artifact.kind !== 'mac-dmg') failUnsupportedArtifact(artifact.kind);

  const locations = installLocations(deps.env);
  const targetDir = locations[scope];
  const bundleName = app.mac.bundleName;
  const stagingDir = path.posix.join(deps.env.downloadsDir, `staging-${app.id}-${randomSuffix()}`);
  await deps.fs.mkdir(stagingDir);

  try {
    onStage?.('extracting');
    const stagedAppPath: string =
      artifact.kind === 'mac-zip'
        ? await extractZip(deps, artifactPath, stagingDir, signal)
        : await extractDmg(deps, artifactPath, stagingDir, signal);

    assertInside(stagingDir, stagedAppPath);

    const stagedXml = await deps.fs.readFile(path.posix.join(stagedAppPath, 'Contents', 'Info.plist'));
    const stagedPlist = readInfoPlist(stagedXml);
    if (stagedPlist.bundleId !== app.bundleId) {
      throw new Error(
        `Downloaded bundle identifies as ${stagedPlist.bundleId ?? 'unknown'}, expected ${app.bundleId}`,
      );
    }

    // The staged bundle is verified, never the archive: this is the code
    // that will run. Nothing under the install location changes before this.
    onStage?.('verifying');
    const verification = await trust.verify(stagedAppPath, signal);
    request.onVerification?.(verification);

    onStage?.('placing');
    const targetPath = path.posix.join(targetDir, bundleName);
    assertInside(targetDir, targetPath);

    const swap = await swapIntoPlace(
      deps,
      app,
      { stagedAppPath, artifactPath, artifactKind: artifact.kind, sha512: artifact.sha512 },
      targetDir,
      targetPath,
      bundleName,
      { bundleId: app.bundleId, verification },
      signal,
    );
    let installed: InstalledApp | null;
    try {
      installed = await readBundleAt(deps, app, targetPath, scope);
      if (!installed) {
        throw new Error(`Install completed but ${bundleName} was not found afterward`);
      }
      await deps.records?.set(installed);
    } catch (error) {
      await swap.rollback();
      throw error;
    }
    await swap.commit();
    return installed;
  } finally {
    await deps.fs.remove(stagingDir).catch(() => undefined);
  }
}

function failUnsupportedArtifact(kind: string): never {
  throw new Error(`darwin adapter cannot install artifact kind ${kind}`);
}

async function removeBundle(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp, signal?: AbortSignal): Promise<void> {
  if (path.posix.basename(installed.location) !== app.mac.bundleName) {
    throw new Error(`Refusing to remove ${installed.location}: does not match ${app.mac.bundleName}`);
  }
  const locations = installLocations(deps.env);
  if (installed.scope === 'user' || installed.scope === 'system') {
    assertInside(locations[installed.scope], installed.location);
  } else {
    // 'unknown' scope must not be a bypass: the bundle still has to sit under
    // one of the two install roots.
    assertInsideAny([locations.user, locations.system], installed.location);
  }
  // Exact bundle identity, re-read from disk at the moment of removal.
  let installedBundleId: string | null | undefined;
  try {
    installedBundleId = readInfoPlist(
      await deps.fs.readFile(path.posix.join(installed.location, 'Contents', 'Info.plist')),
    ).bundleId;
  } catch {
    if (!(await deps.fs.exists(installed.location))) return; // Already in the Trash.
    throw new Error(`Refusing to remove ${installed.location}: its bundle identity could not be read`);
  }
  if (installedBundleId !== app.bundleId) {
    throw new Error(
      `Refusing to remove ${installed.location}: bundle id ${installedBundleId ?? 'unknown'} is not ${app.bundleId}`,
    );
  }

  const containingDir = path.posix.dirname(installed.location);
  const writable = await deps.fs.writable(containingDir);
  if (writable) {
    await deps.fs.trash(installed.location);
  } else {
    await runElevated(deps, `rm -rf ${shellQuote(installed.location)}`, signal);
  }
}

async function uninstall(deps: PlatformAdapterDeps, request: UninstallRequest): Promise<void> {
  const { app, installed, removeUserData, signal } = request;
  assertNotSelf(app);

  if (installed) await removeBundle(deps, app, installed, signal);
  for (const scope of installed ? [installed.scope] : RECORD_SCOPES) await deps.records?.remove(app.id, scope);

  if (removeUserData) {
    for (const name of userDataDirCandidates(app, 'darwin')) {
      const dir = path.posix.join(deps.env.appDataDir, name);
      assertInside(deps.env.appDataDir, dir);
      await removeUserDataDir(deps.fs, app, dir);
    }
    const updater = updaterCacheDirs(app, 'darwin', deps.env);
    for (const dir of updater.dirs) {
      assertInside(updater.root, dir);
      await deps.fs.remove(dir);
    }
  }
}

async function isRunning(deps: PlatformAdapterDeps, bundlePath: string): Promise<boolean> {
  // The main executable lives at <bundle>/Contents/MacOS/; helper processes
  // live under Contents/Frameworks, so this matches only the app proper.
  const result = await deps.exec('pgrep', ['-f', `${escapeForRegExp(bundlePath)}/Contents/MacOS/`]);
  return result.code === 0;
}

// `terminate` is the Dock's own Quit: the app's quit handlers run, and unlike
// `tell application … to quit` it needs no Automation permission. Matching on
// the bundle path leaves any other copy of the app alone.
const REQUEST_QUIT_SCRIPT = `
ObjC.import('AppKit');
function run(argv) {
  const real = (path) => $(path).stringByResolvingSymlinksInPath.js;
  const target = real(argv[0]);
  $.NSWorkspace.sharedWorkspace.runningApplications.js
    .filter((app) => !app.bundleURL.isNil() && real(app.bundleURL.path.js) === target)
    .forEach((app) => app.terminate);
}`;

async function requestQuit(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<void> {
  const result = await deps.exec('osascript', ['-l', 'JavaScript', '-e', REQUEST_QUIT_SCRIPT, installed.location], { timeoutMs: 15_000 });
  if (result.code !== 0) {
    throw new Error(`Could not ask ${app.productName} to quit (${result.code}): ${result.stderr}`);
  }
}

async function launch(deps: PlatformAdapterDeps, app: SuiteAppDescriptor, installed: InstalledApp): Promise<void> {
  const result = await deps.exec('open', ['-a', installed.location]);
  if (result.code !== 0) {
    throw new Error(`Failed to launch ${app.productName} (${result.code}): ${result.stderr}`);
  }
}

const BACKUP_NAME = /^\.(.+\.app)\.(backup|incoming)-[0-9a-f]{8}$/;

function replacementBackupScope(env: PlatformEnv, app: SuiteAppDescriptor, targetPath: string, backupPath: string): InstallScope | null {
  const scope = scopeForPath(env, targetPath);
  const directory = path.posix.dirname(targetPath);
  const backup = BACKUP_NAME.exec(path.posix.basename(backupPath));
  if (!scope || directory !== installLocations(env)[scope]) return null;
  if (path.posix.basename(targetPath) !== app.mac.bundleName || path.posix.dirname(backupPath) !== directory) return null;
  return backup?.[1] === app.mac.bundleName && backup[2] === 'backup' ? scope : null;
}

/**
 * Finishes or undoes one interrupted replacement. The swap keeps one
 * invariant (the target is only ever absent or a complete bundle), so:
 * target absent -> put the backup back; target a valid bundle -> the new app
 * was already in place, drop the backup; anything else is left for a human.
 */
async function resolveOrphanBackup(
  deps: PlatformAdapterDeps,
  app: SuiteAppDescriptor,
  targetPath: string,
  backupPath: string,
  scope: InstallScope,
): Promise<RecoveryAction | null> {
  const targetDir = path.posix.dirname(targetPath);
  if (!(await deps.fs.exists(backupPath))) return null;
  if (!(await deps.fs.writable(targetDir))) {
    return { app: app.id, path: backupPath, outcome: 'needs-attention', detail: 'The folder needs administrator rights; the backup was left in place.' };
  }
  // A user-writable journal does not establish ownership of the backup.
  if (!(await readBundleAt(deps, app, backupPath, scope))) {
    return { app: app.id, path: backupPath, outcome: 'needs-attention', detail: 'The backup was left in place because it does not match the expected app.' };
  }
  if (!(await deps.fs.exists(targetPath))) {
    await deps.fs.rename(backupPath, targetPath);
    return { app: app.id, path: targetPath, outcome: 'restored' };
  }
  if (await readBundleAt(deps, app, targetPath, scope)) {
    await deps.fs.remove(backupPath);
    return { app: app.id, path: targetPath, outcome: 'completed' };
  }
  return { app: app.id, path: backupPath, outcome: 'needs-attention', detail: 'The installed bundle is not the expected app; the backup was left in place.' };
}

async function recover(deps: PlatformAdapterDeps): Promise<RecoveryAction[]> {
  const actions: RecoveryAction[] = [];
  const handled = new Set<string>();
  const note = (action: RecoveryAction | null): void => {
    if (action) actions.push(action);
  };

  for (const entry of deps.journal?.pending() ?? []) {
    try {
      const app = suiteApp(entry.app);
      const scope = replacementBackupScope(deps.env, app, entry.targetPath, entry.backupPath);
      if (!scope) {
        note({ app: entry.app, path: entry.backupPath, outcome: 'needs-attention', detail: 'The recovery record does not point to this app’s install location.' });
        continue;
      }
      // An unrelated journal entry must not suppress orphan recovery.
      handled.add(entry.backupPath);
      const action = await resolveOrphanBackup(deps, app, entry.targetPath, entry.backupPath, scope);
      note(action);
      // A needs-attention entry stays journaled so the next launch retries it.
      if (action?.outcome !== 'needs-attention') await deps.journal?.end(entry.id);
    } catch (error) {
      note({ app: entry.app, path: entry.backupPath, outcome: 'needs-attention', detail: error instanceof Error ? error.message : String(error) });
    }
  }

  // Backups the journal never heard of (a crash before it existed, or a lost
  // journal): same rules, found by name in the two install roots.
  const locations = installLocations(deps.env);
  for (const scope of ['user', 'system'] as const) {
    const dir = locations[scope];
    let names: string[];
    try {
      names = await deps.fs.readDir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const match = BACKUP_NAME.exec(name);
      if (!match) continue;
      const id = SUITE_APP_IDS.find((candidate: SuiteAppId) => suiteApp(candidate).mac.bundleName === match[1]);
      if (!id) continue;
      const backupPath = path.posix.join(dir, name);
      if (handled.has(backupPath)) continue;
      try {
        if (match[2] === 'incoming') {
          // A half-copied cross-volume placement: never a complete app.
          if (await deps.fs.writable(dir)) {
            await deps.fs.remove(backupPath);
            note({ app: id, path: backupPath, outcome: 'removed-orphan' });
          }
          continue;
        }
        note(await resolveOrphanBackup(deps, suiteApp(id), path.posix.join(dir, match[1]!), backupPath, scope));
      } catch (error) {
        note({ app: id, path: backupPath, outcome: 'needs-attention', detail: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return actions;
}

export function createDarwinPlatformAdapter(deps: PlatformAdapterDeps): PlatformAdapter {
  const trust = createSignatureTrust({
    inspect: (target, signal) => inspectMacBundle(deps.exec, target, { gatekeeper: true, signal }),
    inspectSelf: (target) => inspectMacBundle(deps.exec, target, { gatekeeper: false }),
    selfTarget: deps.env.selfSignaturePath,
  });
  return {
    platform: 'darwin',
    installLocations: () => installLocations(deps.env),
    systemScopeWritable: () => deps.fs.writable('/Applications'),
    discover: (app) => discover(deps, app),
    install: (request) => install(deps, trust, request),
    uninstall: (request) => uninstall(deps, request),
    isRunning: (_app, installedApp) => isRunning(deps, installedApp.location),
    requestQuit: (app, installedApp) => requestQuit(deps, app, installedApp),
    launch: (app, installedApp) => launch(deps, app, installedApp),
    revealPath: (installedApp) => installedApp.location,
    recover: () => recover(deps),
  };
}

