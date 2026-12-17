import type { BrowserWindow, IpcMainInvokeEvent, MessagePortMain } from 'electron';
import type { NdiServiceLike } from '@lumacast/engine';
import type { AppSnapshot, NdiGpuSceneSnapshot, NdiOutputConfigMap, NdiOutputName, PersistenceProgress } from '@lumacast/protocol';
import type { MediaDerivativeService } from '../media-derivatives';
import type { MediaLibraryService } from '../media-library';
import type { PathGrantRegistry } from '../path-grants';
import type { RecoveryStateStore } from '../recovery-state';
import type { PersistenceServiceLike } from '../persistence/persistence-service-proxy';

export interface IpcOptions {
  onPersistenceProgress?: (progress: PersistenceProgress) => void;
  getLatestPersistenceProgress?: () => PersistenceProgress | null;
  publishNdiGpuScene?: (snapshot: NdiGpuSceneSnapshot) => void;
  saveNdiOutputConfigs?: (configs: NdiOutputConfigMap) => void;
  createNdiFrameTransport?: (name: NdiOutputName) => MessagePortMain | null;
  createNdiAudioTransport?: (name: NdiOutputName) => MessagePortMain | null;
  /** Shared with the window recovery wiring in `index.ts`; created internally when omitted. */
  recoveryState?: RecoveryStateStore;
  /** Blacks out NDI outputs; a renderer-initiated reload awaits it first, like the crash path. */
  blackoutNdi?: () => void | Promise<void>;
  pathGrants?: PathGrantRegistry;
  /** The folder the stream runtime records to, or null while it is not started. Lets the status bar show its free space. */
  getRecordingDirectory?: () => string | null;
}

/** Shared services and helpers every domain module receives from `registerIpcHandlers`. */
export interface IpcContext {
  repo: PersistenceServiceLike;
  ndiService: NdiServiceLike;
  mediaLibrary: MediaLibraryService;
  mediaDerivatives: MediaDerivativeService;
  options: IpcOptions;
  pathGrants: PathGrantRegistry;
  getMainWindow: () => BrowserWindow | null;
  reportPersistenceProgress: (progress: PersistenceProgress) => void;
  getSnapshotWithHeartbeat: () => Promise<AppSnapshot>;
  getDialogWindow: (event: IpcMainInvokeEvent) => BrowserWindow | null;
  sanitizeSuggestedFileBaseName: (name: string, fallback: string) => string;
  sanitizeSuggestedBundleName: (name: string) => string;
  ensureFileExtension: (filePath: string, extension: string) => string;
  ensureBundleExtension: (filePath: string) => string;
  showSaveDialogForEvent: (event: IpcMainInvokeEvent, options: Electron.SaveDialogOptions) => Promise<Electron.SaveDialogReturnValue>;
  showOpenDialogForEvent: (event: IpcMainInvokeEvent, options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
}
