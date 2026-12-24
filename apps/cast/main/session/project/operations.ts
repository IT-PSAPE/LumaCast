import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import type { PersistenceMethodName, PersistenceServiceLike } from '../../persistence/persistence-protocol';

/**
 * What every persistence operation does in a session. A read is answered by this
 * machine's active database; a write is decided and numbered by the host. Adding an
 * operation without classifying it here fails to compile.
 */
export const PERSISTENCE_OPERATION_KINDS = {
  getSnapshot: 'read',
  listCues: 'read',
  createCue: 'write',
  updateCue: 'write',
  deleteCue: 'write',
  listAutomations: 'read',
  createAutomation: 'write',
  updateAutomation: 'write',
  deleteAutomation: 'write',
  setAutomationOrder: 'write',
  listTriggerBindings: 'read',
  createTriggerBinding: 'write',
  deleteTriggerBinding: 'write',
  listPlaybackSchedules: 'read',
  savePlaybackSchedule: 'write',
  deletePlaybackSchedule: 'write',
  listSlideTags: 'read',
  createSlideTag: 'write',
  updateSlideTag: 'write',
  deleteSlideTag: 'write',
  assignSlideTags: 'write',
  listTimers: 'read',
  createTimer: 'write',
  updateTimer: 'write',
  deleteTimer: 'write',
  applyPatch: 'write',
  restoreFromSnapshot: 'write',
  exportBundle: 'read',
  estimateBundleExport: 'read',
  inspectImportBundle: 'read',
  finalizeImportBundle: 'write',
  createPlaylist: 'write',
  createSeparator: 'write',
  renameSeparator: 'write',
  setSeparatorColor: 'write',
  movePlaylistRow: 'write',
  removePlaylistRow: 'write',
  addItemToPlaylist: 'write',
  createPresentation: 'write',
  createLyric: 'write',
  createTheme: 'write',
  updateTheme: 'write',
  deleteTheme: 'write',
  applyThemeToItem: 'write',
  syncThemeToLinkedItems: 'write',
  detachThemeFromItem: 'write',
  applyThemeToOverlay: 'write',
  createItem: 'write',
  duplicateItem: 'write',
  movePresentation: 'write',
  moveLyric: 'write',
  movePlaylist: 'write',
  setPlaylistOrder: 'write',
  deletePlaylist: 'write',
  deletePresentation: 'write',
  deleteLyric: 'write',
  renamePlaylist: 'write',
  setPlaylistIcon: 'write',
  renamePresentation: 'write',
  renameLyric: 'write',
  setLyricBlankSlides: 'write',
  saveLyric: 'write',
  createSlide: 'write',
  deleteSlide: 'write',
  updateSlideNotes: 'write',
  updateSlideBackground: 'write',
  duplicateSlide: 'write',
  setSlideOrder: 'write',
  createElement: 'write',
  createElementsBatch: 'write',
  updateElement: 'write',
  updateElementsBatch: 'write',
  deleteElement: 'write',
  deleteElementsBatch: 'write',
  createMediaAsset: 'write',
  deleteMediaAsset: 'write',
  updateMediaAssetSrc: 'write',
  getMediaAsset: 'read',
  getMediaAssets: 'read',
  buildMediaAssetPatch: 'read',
  updateMediaAssetMetadata: 'write',
  createOverlay: 'write',
  updateOverlay: 'write',
  setOverlayEnabled: 'write',
  deleteOverlay: 'write',
  setOverlayOrder: 'write',
  createStage: 'write',
  updateStage: 'write',
  deleteStage: 'write',
  setStageOrder: 'write',
  setThemeOrder: 'write',
  duplicateStage: 'write',
  exportProjectBackup: 'read',
  validateProjectBackup: 'read',
  restoreProjectBackup: 'write',
  listPlaylists: 'read',
  getPlaylist: 'read',
  listItems: 'read',
  getItem: 'read',
  getSlide: 'read',
  listMediaAssets: 'read',
  listThemes: 'read',
  listOverlays: 'read',
  listStages: 'read',
  getProjectOverview: 'read',
  searchContent: 'read',
} as const satisfies Record<PersistenceMethodName, 'read' | 'write'>;

export type PersistenceWriteOperation = {
  [K in PersistenceMethodName]: (typeof PERSISTENCE_OPERATION_KINDS)[K] extends 'write' ? K : never;
}[PersistenceMethodName];

type ReportsItsChange<K extends PersistenceMethodName> =
  Awaited<ReturnType<PersistenceServiceLike[K]>> extends SnapshotPatch | { patch: SnapshotPatch } | AppSnapshot | null ? true : false;
type Assert<T extends true> = T;
/** The host can only pass on what a write says it changed, so every shared write has to answer with it. */
export type EveryWriteReportsItsChange = Assert<ReportsItsChange<Exclude<PersistenceWriteOperation, 'restoreProjectBackup'>>>;

export function isWriteOperation(operation: PersistenceMethodName): operation is PersistenceWriteOperation {
  return PERSISTENCE_OPERATION_KINDS[operation] === 'write';
}

/**
 * Writes no other machine may ask for: they replace the whole project, or record
 * what this machine measured in its own files.
 */
export const PEER_FORBIDDEN_WRITES = [
  'restoreFromSnapshot',
  'restoreProjectBackup',
  'updateMediaAssetMetadata',
] as const satisfies readonly PersistenceWriteOperation[];

export type PeerWriteOperation = Exclude<PersistenceWriteOperation, (typeof PEER_FORBIDDEN_WRITES)[number]>;

const FORBIDDEN: ReadonlySet<string> = new Set(PEER_FORBIDDEN_WRITES);

export function isPeerWriteOperation(operation: string): operation is PeerWriteOperation {
  return Object.hasOwn(PERSISTENCE_OPERATION_KINDS, operation)
    && PERSISTENCE_OPERATION_KINDS[operation as PersistenceMethodName] === 'write'
    && !FORBIDDEN.has(operation);
}
