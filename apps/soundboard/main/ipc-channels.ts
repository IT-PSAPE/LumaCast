export const IPC_CHANNELS = {
  load: 'soundboard:load',
  createBoard: 'soundboard:create-board',
  renameBoard: 'soundboard:rename-board',
  removeBoard: 'soundboard:remove-board',
  importSounds: 'soundboard:import-sounds',
  removeSound: 'soundboard:remove-sound',
  updateSound: 'soundboard:update-sound',
  undoRemoval: 'soundboard:undo-removal',
  recoveryState: 'soundboard:recovery-state',
  startFresh: 'soundboard:start-fresh',
} as const;
