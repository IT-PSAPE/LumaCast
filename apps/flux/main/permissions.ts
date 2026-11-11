import type { Session } from 'electron';

/**
 * Deny every Chromium permission request and check by default. The renderer
 * is a single trusted local page that needs none (no camera, microphone,
 * notifications, clipboard-read, ...); granting is opt-in per permission.
 */
export function denyAllPermissions(session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>) {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
}
