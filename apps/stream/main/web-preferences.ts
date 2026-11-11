import { createSecureWebPreferences, type SecureWebPreferences } from '@lumacast/desktop';

/**
 * The shared secure web preferences for windows that load no preload script
 * (projector popups, offscreen browser sources): same sandbox/isolation
 * posture as the main window, without a `preload` entry.
 */
export function createPreloadlessWebPreferences(): Omit<SecureWebPreferences, 'preload'> {
  const { preload: _preload, ...secure } = createSecureWebPreferences('');
  return secure;
}
