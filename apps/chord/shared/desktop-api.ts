// The LumaChord renderer's entire privileged surface, and the only module
// both processes depend on. It is a contract boundary, not code: no Electron,
// no Node builtins, and no main-process module may be named here, so the same
// shape is importable from main (which implements it over IPC) and from the
// renderer (which consumes `window.lumachord`).
//
// The renderer owns the document, playback, rendering, and the export
// encoder; main owns dialogs, the filesystem, the media scheme, menus, and
// the export file sink.
import type { ProjectDocument, ChordProject, RecentProject } from './project';

/** An opened (or recovered) project plus the media main could not admit. */
export interface OpenedDocument extends ProjectDocument {
  mediaFailures: MediaFailure[];
}

export type ImportKind = 'audio' | 'image' | 'video' | 'cues';

/** A file main has admitted: only admitted paths resolve on the media scheme. */
export interface ImportedFile {
  kind: ImportKind;
  path: string;
  name: string;
  /** `lumachord://file/<encoded path>`; null for cue files (read as text). */
  url: string | null;
  sizeBytes: number;
}

/** Why a project's media file could not be admitted when the project opened. */
export type MediaFailureReason = 'not-found' | 'unsupported' | 'too-large' | 'unreadable';

/** One referenced media file main could not admit; the project still opens with it flagged missing. */
export interface MediaFailure {
  channel: 'audio' | 'background';
  path: string;
  reason: MediaFailureReason;
}

/** An unsaved document a previous run left behind (crash, power loss). */
export interface RecoveryEntry {
  /** The recovered project's id. */
  id: string;
  title: string;
  /** Where the project was saved, or null when it never was. */
  path: string | null;
  /** ISO time of the last autosave. */
  savedAt: string;
}

export interface PortableCopyResult {
  /** The new project file inside the portable folder. */
  projectPath: string;
  /** The folder users move together with the project file. */
  folderPath: string;
}

export interface PortableCopyProgress {
  jobId: string;
  phase: 'validating' | 'copying' | 'writing-project';
  bytesCopied: number;
  bytesTotal: number;
  filesCopied: number;
  filesTotal: number;
  currentFile: string | null;
}

export type CueFileFormat = 'csv' | 'lrc' | 'srt';

export type MenuCommand =
  | 'new'
  | 'open'
  | 'save'
  | 'save-as'
  | 'collect-media'
  | 'close'
  | 'import-audio'
  | 'import-cues'
  | 'import-background'
  | 'export'
  | 'export-cues'
  | 'undo'
  | 'redo'
  | 'play-pause'
  | 'add-cue'
  | 'split-cue'
  | 'delete-selection'
  | 'duplicate-cue'
  | 'set-cue-start'
  | 'set-cue-end'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-fit';

export interface ExportSink {
  id: string;
  path: string;
}

export interface ChordDesktopAPI {
  // Documents
  newProject: () => Promise<ProjectDocument>;
  /** Shows the open dialog when `path` is omitted; null when cancelled. */
  openProject: (path?: string) => Promise<OpenedDocument | null>;
  /** Save-as dialog when the document has no path or `saveAs` is set; null when cancelled. */
  saveProject: (document: ProjectDocument, options?: { saveAs?: boolean }) => Promise<string | null>;
  recentProjects: () => Promise<RecentProject[]>;
  /** Autosaves the dirty document to the recovery area (atomic; replaces that document's previous snapshot). */
  writeRecovery: (document: ProjectDocument) => Promise<void>;
  /** Deletes a document's recovery snapshot: after a save, a discard, or a clean close. */
  clearRecovery: (projectId: string) => Promise<void>;
  /** Unsaved documents left by a previous run, newest first. */
  listRecovery: () => Promise<RecoveryEntry[]>;
  /** Loads one snapshot and re-admits its media; null when it is gone or invalid. */
  readRecovery: (projectId: string) => Promise<OpenedDocument | null>;
  /** Creates a self-contained copy of this snapshot in a new folder; leaves the open document unchanged. */
  createPortableCopy: (jobId: string, document: ProjectDocument) => Promise<PortableCopyResult | null>;
  /** Cancels an in-progress portable copy. */
  cancelPortableCopy: (jobId: string) => Promise<void>;
  /** Window title and edited affordance; never the authority for closing. */
  setDocumentState: (state: { title: string; path: string | null; dirty: boolean }) => Promise<void>;
  /** Called after renderer navigation listeners and its unload guard mount. */
  documentNavigationReady: () => Promise<void>;
  /** Completes a native close request; true drains sinks then replays close. */
  requestWindowClose: (approved: boolean) => Promise<boolean>;

  // Media
  importMedia: (kind: ImportKind) => Promise<ImportedFile | null>;
  /** Admits files dropped on the window; unsupported types are skipped. */
  admitFiles: (paths: string[]) => Promise<ImportedFile[]>;
  /** Resolves dropped File objects to paths (preload, via webUtils). */
  pathsForFiles: (files: File[]) => string[];
  /** Re-admits a project's media after open so its scheme URLs resolve. */
  mediaUrl: (path: string) => Promise<string | null>;
  readCueFile: (path: string) => Promise<string>;

  // Cue files
  exportCues: (text: string, format: CueFileFormat, suggestedName: string) => Promise<string | null>;

  // Export sink: the renderer encodes; main writes chunks at byte offsets.
  chooseExportPath: (suggestedName: string, extension: string) => Promise<string | null>;
  exportOpen: (path: string) => Promise<ExportSink>;
  exportWrite: (sinkId: string, position: number, bytes: Uint8Array) => Promise<void>;
  exportClose: (sinkId: string) => Promise<void>;
  /** Deletes the partial file. */
  exportAbort: (sinkId: string) => Promise<void>;
  revealPath: (path: string) => Promise<void>;
  /** Pops the native application menu at window-relative CSS px; for the title-bar menu button on platforms with no menu bar. */
  showApplicationMenu: (x: number, y: number) => Promise<void>;

  /** Reports whether a text field has focus, so main can swap the Edit menu between native editing roles and app commands. */
  setEditableFocus: (editable: boolean) => Promise<void>;

  // Push channels
  onMenuCommand: (callback: (command: MenuCommand) => void) => () => void;
  onPortableCopyProgress: (callback: (progress: PortableCopyProgress) => void) => () => void;
  /** OS/Open Recent intent; renderer acquires and protects the replacement. */
  onOpenProjectRequest: (callback: (path: string) => void) => () => void;
}

declare global {
  interface Window {
    lumachord?: ChordDesktopAPI;
  }
}

export type { ChordProject };
