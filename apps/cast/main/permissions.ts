/**
 * Deny-by-default renderer permission policy.
 *
 * Electron grants every Chromium permission unless a handler is installed.
 * Cast's renderer needs exactly one: `local-fonts`, for `queryLocalFonts()` in
 * the font picker. It does not capture the camera, microphone or screen (NDI
 * audio is tapped from its own media elements, NDI video from its own canvas),
 * does not use geolocation, notifications, MIDI or USB/HID/serial devices, and
 * writes the clipboard through main. Everything else is denied, for the app's
 * own pages as well as any other frame.
 *
 * Pure of Electron's runtime so the policy is unit-testable.
 */
import type { Session } from 'electron';

export const ALLOWED_RENDERER_PERMISSIONS: ReadonlySet<string> = new Set(['local-fonts']);

export function isPermissionAllowed(
  permission: string,
  requestingUrl: string,
  isTrustedUrl: (url: string) => boolean,
): boolean {
  return ALLOWED_RENDERER_PERMISSIONS.has(permission) && isTrustedUrl(requestingUrl);
}

/** Installs the request, check, and device handlers on `session`. */
export function installPermissionPolicy(
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler' | 'setDevicePermissionHandler'>,
  isTrustedUrl: (url: string) => boolean,
  onDenied?: (permission: string) => void,
): void {
  session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const allowed = isPermissionAllowed(permission, details.requestingUrl, isTrustedUrl);
    if (!allowed) onDenied?.(permission);
    callback(allowed);
  });
  session.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => (
    isPermissionAllowed(permission, details.requestingUrl ?? requestingOrigin, isTrustedUrl)
  ));
  session.setDevicePermissionHandler(() => false);
}
