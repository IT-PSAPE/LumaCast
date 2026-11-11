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

const navigationPolicy = createNavigationPolicy({
  approvedExternalOrigins: [
    // main/application-menu.ts Help menu "Release Notes" item.
    'https://github.com',
  ],
});

export const isApprovedExternalUrl = navigationPolicy.isApprovedExternalUrl;
