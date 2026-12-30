// The registry of managed apps: their identities, product names, and the
// per-app conventions (release tag prefixes, version scheme, installed
// artifact names) that the rest of this package reads to parse releases and
// derive state. This is the single source of truth Cloud renders from.
import type { SuiteAppDescriptor, SuiteAppId } from './types';

/**
 * The one GitHub repository every suite release is published to. Cloud pins
 * every API and download URL to this path; a test keeps it equal to the root
 * package.json `repository`.
 */
export const SUITE_REPOSITORY = Object.freeze({ owner: 'IT-PSAPE', repo: 'LumaCast' });

/**
 * The organization prefix every current-generation bundle id/AppUserModelID
 * shares. `isManagedIdentity` uses this to recognize a suite app on disk even
 * when the descriptor for it has not been consulted yet.
 */
export const SUITE_ORGANIZATION = 'com.lumacast';

/**
 * Bundle ids that are managed by the suite but do not carry the
 * `com.lumacast.` prefix. Flux shipped under `app.lumaflux.desktop` before
 * the monorepo existed and keeps that identity across the migration — an
 * installed Flux is still a managed app, it is just not discoverable from the
 * organization prefix alone.
 */
export const LEGACY_MANAGED_IDENTITIES: ReadonlySet<string> = new Set(['app.lumaflux.desktop']);

const HOMEPAGE = 'https://github.com/IT-PSAPE/LumaCast#readme';
/** The repository's name when LumaCast 0.1.5 to 0.1.27 were published. */
const FORMER_HOMEPAGE = 'https://github.com/IT-PSAPE/cast-interface#readme';

/** Suite apps, in the order Cloud lists them. */
export const SUITE_APPS: readonly SuiteAppDescriptor[] = Object.freeze([
  {
    id: 'cloud',
    productName: 'LumaCloud',
    bundleId: 'com.lumacast.cloud',
    summary: 'Installs and updates the suite',
    versionScheme: 'semver',
    releaseTagPrefix: 'cloud-v',
    legacyTagPrefix: null,
    feedTag: 'cloud-feed',
    mac: { bundleName: 'LumaCloud.app' },
    win: { executableName: 'LumaCloud.exe', uninstallKey: '3ceaa114-413b-5fab-8d8d-0aa6fba90024' },
    linux: { executableName: 'lumacloud', debPackageName: 'lumacloud', debHomepages: [HOMEPAGE], appImageArch: true },
  },
  {
    id: 'cast',
    productName: 'LumaCast',
    bundleId: 'com.lumacast.app',
    summary: 'Presentation and NDI output',
    versionScheme: 'semver',
    releaseTagPrefix: 'cast-v',
    legacyTagPrefix: 'v',
    feedTag: 'cast-feed',
    mac: { bundleName: 'LumaCast.app' },
    win: { executableName: 'LumaCast.exe', uninstallKey: '4558e120-c8bd-524a-a0a7-effe3d3400bf' },
    linux: { executableName: 'lumacast', debPackageName: 'lumacast', debHomepages: [HOMEPAGE, FORMER_HOMEPAGE], appImageArch: false },
  },
  {
    id: 'flux',
    productName: 'Lumaflux',
    bundleId: 'app.lumaflux.desktop',
    summary: 'Photo editing with agent automation',
    versionScheme: 'semver-revision',
    releaseTagPrefix: 'flux-v',
    legacyTagPrefix: null,
    feedTag: 'flux-feed',
    mac: { bundleName: 'Lumaflux.app' },
    win: { executableName: 'Lumaflux.exe', uninstallKey: 'f38ae49a-b24f-5cf4-8b9f-ee379e214b14' },
    linux: { executableName: 'lumaflux', debPackageName: 'lumaflux', debHomepages: [HOMEPAGE], appImageArch: true },
  },
  {
    id: 'recast',
    productName: 'Recast',
    bundleId: 'com.lumacast.recast',
    summary: 'File conversion and compression',
    versionScheme: 'semver',
    releaseTagPrefix: 'recast-v',
    legacyTagPrefix: null,
    feedTag: 'recast-feed',
    opensFilesSince: '0.1.4',
    mac: { bundleName: 'Recast.app' },
    win: { executableName: 'Recast.exe', uninstallKey: 'b92e154d-156e-58a7-82cf-69f7e324b05f' },
    linux: { executableName: 'recast', debPackageName: 'recast', debHomepages: [HOMEPAGE], appImageArch: true },
  },
]);

export const SUITE_APP_IDS: readonly SuiteAppId[] = Object.freeze(SUITE_APPS.map((app) => app.id));

export function suiteApp(id: SuiteAppId): SuiteAppDescriptor {
  const app = SUITE_APPS.find((candidate) => candidate.id === id);
  if (!app) {
    throw new Error(`Unknown suite app "${id}"; expected one of ${SUITE_APP_IDS.join(', ')}.`);
  }
  return app;
}

export function isSuiteAppId(value: unknown): value is SuiteAppId {
  return typeof value === 'string' && (SUITE_APP_IDS as readonly string[]).includes(value);
}

const MANAGED_PREFIX = `${SUITE_ORGANIZATION}.`;

/**
 * True when `bundleId` is a `com.lumacast.<segment>` identity (the bare
 * organization id `com.lumacast` does not qualify — it names no app) or one
 * of the pre-monorepo identities in `LEGACY_MANAGED_IDENTITIES`.
 */
export function isManagedIdentity(bundleId: string): boolean {
  if (LEGACY_MANAGED_IDENTITIES.has(bundleId)) return true;
  return bundleId.startsWith(MANAGED_PREFIX) && bundleId.length > MANAGED_PREFIX.length;
}
