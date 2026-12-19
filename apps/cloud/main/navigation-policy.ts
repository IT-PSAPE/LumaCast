import { createNavigationPolicy } from '@lumacast/desktop';

// The renderer trust boundary (secure webPreferences, loopback dev origin,
// exact-path file trust) lives in @lumacast/desktop; this module only binds
// this app's external-link allow-list. Entries must be https: origins the app
// deliberately links to, never derived from renderer input, IPC payloads or
// configuration.
export {
  createSecureWebPreferences,
  describeUrlSchemeForLogging,
  isTrustedRendererUrl,
  resolveDevServerOrigin,
} from '@lumacast/desktop';
export type { RendererTrustOptions, SecureWebPreferences } from '@lumacast/desktop';

// https://github.com - release notes only. `suite-open-release-notes`
// resolves a release's notes URL from the release catalog (fetched over https
// from api.github.com; the catalog is not signed, so main re-checks the URL is
// on github.com) and hands it to `shell.openExternal`; this is what lets that
// call through the deny-by-default window-open handler.
const navigationPolicy = createNavigationPolicy({ approvedExternalOrigins: ['https://github.com'] });

export const isApprovedExternalUrl = navigationPolicy.isApprovedExternalUrl;
