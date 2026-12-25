/** Channels the window invokes; main has one handler for each. */
export const IPC_CHANNELS = {
  command: 'command',
  chooseImport: 'choose-import',
  chooseDirectory: 'choose-directory',
  revealExport: 'reveal-export',
  agentSettings: 'agent-settings',
  updateAgentSettings: 'update-agent-settings',
  recoveryNotice: 'recovery-notice',
  showApplicationMenu: 'show-application-menu',
} as const;

/** Main tells the window that the library changed. */
export const CATALOG_CHANGE_CHANNEL = 'catalog-change';
/** Main passes on a menu choice. */
export const MENU_COMMAND_CHANNEL = 'menu-command';
/** Main hands the window its port to the engine; again after a reload or when the engine restarted. */
export const ENGINE_PORT_CHANNEL = 'engine-port';
