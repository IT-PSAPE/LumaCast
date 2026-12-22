/**
 * Allowlist of filesystem paths the renderer may hand back to main.
 *
 * Bundle import/export, relink replacement media and files attached to a chat
 * message take a path argument. The renderer is untrusted, so main only
 * honours paths it can attribute to a user gesture: a result of a
 * main-process dialog, or a file the user dropped
 * (preload derives the path with `webUtils.getPathForFile`, which only works
 * on a real dropped `File`). Grants are remembered for a short list of recent
 * paths so the inspect-then-finalize import sequence can reuse one pick.
 */
import path from 'node:path';

export type PathGrantKind = 'bundle-export' | 'bundle-import' | 'replacement-media' | 'agent-attachment';

const MAX_GRANTS_PER_KIND = 16;

export interface PathGrantRegistry {
  grant(kind: PathGrantKind, filePath: string): void;
  /** A dropped file may be used wherever the user could have picked it to read. */
  grantDropped(filePath: string): void;
  isGranted(kind: PathGrantKind, filePath: string): boolean;
  /** Throws a user-readable error when the path was not granted for `kind`. */
  assertGranted(kind: PathGrantKind, filePath: string): void;
}

const normalize = (filePath: string): string => path.resolve(filePath);

export function createPathGrantRegistry(): PathGrantRegistry {
  const grants: Record<PathGrantKind, string[]> = {
    'bundle-export': [],
    'bundle-import': [],
    'replacement-media': [],
    'agent-attachment': [],
  };
  function add(kind: PathGrantKind, filePath: string): void {
    const normalized = normalize(filePath);
    const list = grants[kind];
    const existing = list.indexOf(normalized);
    if (existing >= 0) list.splice(existing, 1);
    list.push(normalized);
    if (list.length > MAX_GRANTS_PER_KIND) list.shift();
  }
  const registry: PathGrantRegistry = {
    grant: add,
    grantDropped(filePath) {
      if (typeof filePath !== 'string' || filePath.length === 0 || !path.isAbsolute(filePath)) return;
      add('bundle-import', filePath);
      add('replacement-media', filePath);
      add('agent-attachment', filePath);
    },
    isGranted(kind, filePath) {
      return typeof filePath === 'string' && filePath.length > 0 && grants[kind].includes(normalize(filePath));
    },
    assertGranted(kind, filePath) {
      if (!registry.isGranted(kind, filePath)) {
        throw new Error('That file was not chosen in a file dialog. Choose it again to continue.');
      }
    },
  };
  return registry;
}
