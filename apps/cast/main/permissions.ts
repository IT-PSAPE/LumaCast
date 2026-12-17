/**
 * Deny-by-default renderer permission policy.
 *
 * Electron grants every Chromium permission unless a handler is installed.
 * Cast's renderer needs exactly one: `local-fonts`, for `queryLocalFonts()` in
 * the font picker. It does not capture the camera, microphone or screen (NDI
 * audio is tapped from its own media elements, NDI video from its own canvas),
 * does not use geolocation, notifications, MIDI or USB/HID/serial devices, and
 * writes the clipboard through main. Everything else is denied, for the app's
 * own pages as well as any other frame. The stream runtime adds its own camera, microphone, screen and speaker
 * policy through `PermissionExtension`, which stays denied until that runtime has started.
 *
 * Pure of Electron's runtime so the policy is unit-testable.
 */
import type { Session, WebContents } from 'electron';

export const ALLOWED_RENDERER_PERMISSIONS: ReadonlySet<string> = new Set(['local-fonts']);

export function isPermissionAllowed(
  permission: string,
  requestingUrl: string,
  isTrustedUrl: (url: string) => boolean,
): boolean {
  return ALLOWED_RENDERER_PERMISSIONS.has(permission) && isTrustedUrl(requestingUrl);
}

/**
 * A second policy composed with Cast's: the stream runtime's. A permission is granted when either allows it, so the
 * extension can only add to the allow-list; it owns its own trust checks (workbench window, trusted URL) and must deny
 * everything else.
 */
export interface PermissionExtension {
  request(webContents: WebContents, permission: string, details: { requestingUrl: string; isMainFrame: boolean; mediaTypes?: readonly string[] }): boolean;
  check(webContents: WebContents, permission: string, details: { requestingUrl?: string; isMainFrame: boolean; mediaType?: string }): boolean;
}

/** Installs the request, check, and device handlers on `session`. */
export function installPermissionPolicy(
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler' | 'setDevicePermissionHandler'>,
  isTrustedUrl: (url: string) => boolean,
  onDenied?: (permission: string) => void,
  extension?: PermissionExtension,
): void {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const allowed = isPermissionAllowed(permission, details.requestingUrl, isTrustedUrl)
      || (extension?.request(webContents, permission, details) ?? false);
    if (!allowed) onDenied?.(permission);
    callback(allowed);
  });
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => (
    isPermissionAllowed(permission, details.requestingUrl ?? requestingOrigin, isTrustedUrl)
    || (webContents !== null && (extension?.check(webContents, permission, details) ?? false))
  ));
  session.setDevicePermissionHandler(() => false);
}
