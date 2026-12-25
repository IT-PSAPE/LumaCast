/** Channels the window invokes; main has one handler for each. */
export const IPC_CHANNELS = {
  command: 'command',
  chooseImport: 'choose-import',
  chooseDirectory: 'choose-directory',
  revealExport: 'reveal-export',
  recoveryNotice: 'recovery-notice',
  revealDamagedLibrary: 'reveal-damaged-library',
  showApplicationMenu: 'show-application-menu',
} as const;

/** Main tells the window that the library changed. */
export const CATALOG_CHANGE_CHANNEL = 'catalog-change';
/** Main passes on a menu choice. */
export const MENU_COMMAND_CHANNEL = 'menu-command';
/** Main hands the window its port to the engine; again after a reload or when the engine restarted. */
export const ENGINE_PORT_CHANNEL = 'engine-port';

/** The assistant's own, next to the ones every app's chat has (`AGENT_CHANNELS`, `AGENT_EVENTS`). */
export const ASSISTANT_CHANNELS = {
  /** Main asks the person; the window answers, unless main takes the question back. */
  ask: 'assistant:ask',
  askCancelled: 'assistant:ask-cancelled',
  answer: 'assistant:answer',
  onScreen: 'assistant:on-screen',
  /** A file the person dropped on the window. Only the preload script can say so. */
  dropped: 'assistant:dropped',
} as const;
