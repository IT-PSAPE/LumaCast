// Guards every platform adapter must apply before a destructive
// operation. Kept together, and kept tiny, because both exist for the same
// reason: a derived path or a wrong app id must never turn install/uninstall
// into "delete something unrelated" or "delete LumaCloud itself".
import { assertInside, type PathStyle } from '@lumacast/installed-apps';
import type { SuiteAppDescriptor } from '@lumacast/suite';

export { assertInside, assertPlainFileName } from '@lumacast/installed-apps';

/**
 * LumaCloud manages the other suite apps, never itself: installing over
 * itself would overwrite the running app's own files mid-install, and
 * uninstalling itself would delete a running app. Every adapter's install
 * and uninstall calls this first.
 */
export function assertNotSelf(app: SuiteAppDescriptor): void {
  if (app.id === 'cloud') {
    throw new Error('LumaCloud cannot install or remove itself');
  }
}

/** Like `assertInside`, passing when `target` is inside any one of `bases`. */
export function assertInsideAny(bases: readonly string[], target: string, style?: PathStyle): void {
  for (const base of bases) {
    try {
      assertInside(base, target, style);
      return;
    } catch {
      // try the next root
    }
  }
  throw new Error(`Refusing to touch a path outside the install locations (${bases.join(', ')}): ${target}`);
}
