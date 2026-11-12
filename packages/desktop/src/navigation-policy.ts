import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Shared renderer trust boundary for every LumaCast Electron app, generalised
// from the per-app `main/navigation-policy.ts` copies. Deliberately free of any
// `electron` import so it can be unit-tested as pure functions; each app's
// main/window.ts binds it to real BrowserWindow events.
//
// Strictest-common defaults: deny by default, exact-origin loopback dev trust,
// exact normalised-path file trust, no credentialed URLs, https-only external
// links against an explicit per-app allow-list. Parameterised differences:
// the external-origin allow-list and extra window-open URLs (e.g. Stream's
// `about:blank` projector popup).

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface RendererTrustOptions {
  /** Absolute path of the app's own built renderer entry point. */
  packagedRendererFile: string;
  /** Origin of the Vite dev server, or null outside `electron-vite dev`. */
  devServerOrigin: string | null;
}

/**
 * webPreferences that define the renderer trust boundary. Each flag is a
 * literal type, not `boolean`: a value that weakens the posture (e.g.
 * `sandbox: false`) does not type-check, so `createAppWindow` can accept this
 * type and callers cannot smuggle an unsafe override through it.
 */
export interface SecureWebPreferences {
  preload: string;
  sandbox: true;
  contextIsolation: true;
  nodeIntegration: false;
  nodeIntegrationInWorker: false;
  nodeIntegrationInSubFrames: false;
  webSecurity: true;
  allowRunningInsecureContent: false;
  experimentalFeatures: false;
}

/** The same posture for windows that run no preload script (popups, offscreen sources): no `preload` key at all. */
export type PreloadlessWebPreferences = Omit<SecureWebPreferences, 'preload'>;

export function createSecureWebPreferences(preloadPath: string): SecureWebPreferences;
export function createSecureWebPreferences(): PreloadlessWebPreferences;
export function createSecureWebPreferences(preloadPath?: string): SecureWebPreferences | PreloadlessWebPreferences {
  const posture: PreloadlessWebPreferences = {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
  };
  return preloadPath === undefined ? posture : { preload: preloadPath, ...posture };
}

function hasUrlCredentials(parsed: URL): boolean {
  return parsed.username !== '' || parsed.password !== '';
}

/** Trusted dev-server origin from `ELECTRON_RENDERER_URL`, or null when absent, invalid, credentialed, non-HTTP(S) or non-loopback. */
export function resolveDevServerOrigin(devServerUrl: string | null | undefined): string | null {
  if (!devServerUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(devServerUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (hasUrlCredentials(parsed)) return null;
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) return null;
  return parsed.origin;
}

/** Deny-by-default `will-navigate` check: own packaged file (exact path) or the exact loopback dev origin. */
export function isTrustedRendererUrl(value: string, options: RendererTrustOptions): boolean {
  if (!value) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol === 'file:') {
    if (hasUrlCredentials(parsed)) return false;
    let filePath: string;
    try {
      filePath = fileURLToPath(parsed);
    } catch {
      return false;
    }
    // Exact normalised equality, never a suffix match (local-file escape).
    return path.normalize(filePath) === path.normalize(options.packagedRendererFile);
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (hasUrlCredentials(parsed)) return false;
    if (!options.devServerOrigin) return false;
    return parsed.origin === options.devServerOrigin;
  }
  return false;
}

/** Scheme-only description for denial logs; never surfaces file paths. */
export function describeUrlSchemeForLogging(value: string): string {
  try {
    return new URL(value).protocol;
  } catch {
    return 'unparseable';
  }
}

export interface NavigationPolicyOptions {
  /**
   * https origins the app deliberately links to (e.g. `https://github.com`).
   * Must be hard-coded by the app, never derived from renderer input.
   */
  approvedExternalOrigins?: readonly string[];
  /** Exact URLs a window-open request may use to create an in-app popup (e.g. `about:blank`). */
  allowedPopupUrls?: readonly string[];
}

export interface NavigationPolicy {
  isApprovedExternalUrl: (value: string) => boolean;
  isAllowedPopupUrl: (value: string) => boolean;
}

export function createNavigationPolicy(options: NavigationPolicyOptions = {}): NavigationPolicy {
  const origins = new Set<string>();
  for (const origin of options.approvedExternalOrigins ?? []) {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') throw new Error(`Approved external origin must be https: ${origin}`);
    if (hasUrlCredentials(parsed)) throw new Error(`Approved external origin must not carry credentials: ${origin}`);
    origins.add(parsed.origin);
  }
  const popups = new Set(options.allowedPopupUrls ?? []);

  return {
    isApprovedExternalUrl(value) {
      if (!value) return false;
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        return false;
      }
      if (parsed.protocol !== 'https:') return false;
      if (hasUrlCredentials(parsed)) return false;
      return origins.has(parsed.origin);
    },
    isAllowedPopupUrl: (value) => popups.has(value),
  };
}
