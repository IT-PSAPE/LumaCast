// The complete set of IPC channel names, in one place, so the preload bridge
// and the main-process handlers cannot drift apart: every channel the renderer
// can `invoke` appears exactly once here, and main registers a handler for
// each of them. The two push channels are main-to-renderer only and are
// deliberately not in the invoked set.
export const IPC_CHANNELS = {
  newProject: 'project-new',
  openProject: 'project-open',
  saveProject: 'project-save',
  recentProjects: 'project-recent',
  portableCopy: 'project-portable-copy',
  portableCopyCancel: 'project-portable-copy-cancel',
  writeRecovery: 'recovery-write',
  clearRecovery: 'recovery-clear',
  listRecovery: 'recovery-list',
  readRecovery: 'recovery-read',
  setDocumentState: 'project-document-state',
  documentNavigationReady: 'document-navigation-ready',
  requestWindowClose: 'window-close-request',
  importMedia: 'media-import',
  admitFiles: 'media-admit',
  mediaUrl: 'media-url',
  readCueFile: 'cues-read',
  exportCues: 'cues-export',
  chooseExportPath: 'export-choose-path',
  exportOpen: 'export-open',
  exportWrite: 'export-write',
  exportClose: 'export-close',
  exportAbort: 'export-abort',
  revealPath: 'reveal-path',
  showApplicationMenu: 'window-show-menu',
  setEditableFocus: 'menu-editable-focus',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

/** Pushed when the application menu (or a shortcut) issues a command. */
export const MENU_COMMAND_CHANNEL = 'menu-command';
/** Pushed when the OS asks the app to open a project file. */
export const OPEN_PROJECT_REQUEST_CHANNEL = 'open-project-request';
/** Main-to-renderer byte progress for an active portable copy. */
export const PORTABLE_COPY_PROGRESS_CHANNEL = 'portable-copy-progress';

/** Channels the renderer invokes, in the order main registers them. */
export const INVOKED_CHANNELS: readonly IpcChannel[] = Object.values(IPC_CHANNELS);
