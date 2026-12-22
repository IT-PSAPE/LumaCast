// The Lumaflux renderer's entire privileged surface, and the only module that
// both processes depend on. It is a contract boundary, not code: no Electron,
// no Node builtins, and no Node-side photo package may be named here, so the
// same shape is importable from main (which implements it over IPC) and from
// the renderer (which consumes `window.lumaflux`).
//
// `window.lumaflux` is the established global name and is deliberately
// unchanged: renaming it would orphan every existing renderer call site and any
// user script that reads the bridge. Photo metadata and edit types come from
// @lumacast/photo-model, which is renderer-safe by construction.
import type { AgentSettings, Recipe } from '@lumacast/photo-model';
import type { AppCommand } from './app-command';
import type { PhotoCommand } from './photo-command';

/** The only preview frame retained in a named main-process cache slot. */
export type PreviewPurpose = 'compare-original';

/** What the renderer is told after the catalog was restored from its backup. */
export type RecoveryNotice = { damagedPath: string };

export interface DesktopAPI {
  /** `process.platform`, for platform-correct shortcut labels. */
  platform: string;
  command: PhotoCommand;
  chooseImport: (folder?: boolean) => Promise<string[]>;
  chooseDirectory: () => Promise<string | null>;
  chooseRelink: () => Promise<string | null>;
  /** Renders a viewer frame in main and resolves to a `lumaflux://preview/<token>` URL. */
  preview: (
    id: string,
    recipe?: Recipe,
    maxDimension?: number,
    purpose?: PreviewPurpose,
  ) => Promise<string>;
  assetUrl: (id: string, revision: number) => string;
  pathsForFiles: (files: File[]) => string[];
  onChange: (callback: () => void) => () => void;
  onMenuCommand: (callback: (command: AppCommand) => void) => () => void;
  /** Pops up the native application menu at a point in the window; the title bar's menu button uses it on Windows and Linux. */
  showApplicationMenu: (x: number, y: number) => Promise<void>;
  settings: () => Promise<AgentSettings>;
  updateSettings: (enabled: boolean, roots: string[]) => Promise<AgentSettings>;
  /** Resolves the restore notice once (null thereafter, or if no restore happened). */
  takeRecoveryNotice: () => Promise<RecoveryNotice | null>;
}
