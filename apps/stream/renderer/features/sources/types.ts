import { type Dispatch, type RefObject, type SetStateAction, type PointerEvent as ReactPointerEvent } from 'react';
import { type SelectionModifiers } from '@lumacast/selection';
import { type SourceSnapGuide } from '../../source/source-transform';
import { type AudioFilters, type AudioMonitoring, type AudioTrack, type ChromaKeyFilter, type MediaKind, type SourceCrop, type SourceFilters, type StreamProject, type StreamScene, type StreamSource, type StreamTextStyle } from '../../../shared/desktop-api';
import { StreamAPI } from '../../../shared/desktop-api';
import type { FileDropTarget } from './file-drop-target';

export type SourceSelectionEvent = Pick<SelectionModifiers, 'shiftKey' | 'metaKey' | 'ctrlKey'> & { type?: string };

export interface UseSourcesParams {
  api: StreamAPI;
  project: StreamProject | null;
  projectRef: RefObject<StreamProject | null>;
  /** Stable identity for the active collection/profile pair; guards async file drops across workspace switches. */
  workspaceKey: string;
  allSources: StreamSource[];
  activeScene: StreamScene | null;
  liveScene: StreamScene | null;
  /** Runtime IDs visible in the committed Program snapshot. */
  programSourceIds?: ReadonlySet<string>;
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
  setActionError: (message: string) => void;
  working: boolean;
  setWorking: Dispatch<SetStateAction<boolean>>;

  // DOM element maps rendered by App.tsx (RuntimeVideoBank / CanvasComposition).
  videoElements: RefObject<Map<string, HTMLVideoElement>>;
  imageElements: RefObject<Map<string, HTMLImageElement>>;
  mediaElements: RefObject<Map<string, HTMLMediaElement>>;

  // Capture primitives this feature needs to keep a source's live runtime in sync with edits.
  runtimes: RefObject<Map<string, MediaStream>>;
  mixer: RefObject<{ setSettings(id: string, settings: { volume: number; muted: boolean }): void; setProgramActive(id: string, active: boolean): void; setAudioMonitoring(id: string, monitoring: AudioMonitoring): void; setAudioTracks(id: string, tracks: AudioTrack[]): void; setAudioFilters(id: string, filters: AudioFilters | undefined): boolean | void; setNoiseSuppression(id: string, enabled: boolean): Promise<boolean> | void } | null>;
  /** Only checked for key membership here (`.has(id)`) — the value type is capture's concern. */
  applicationAudioInputs: RefObject<Map<string, unknown>>;
  applicationAudioSessions: RefObject<Map<string, { pid: number; path: string }>>;
  attachRuntime: (source: StreamSource, stream: MediaStream, programActiveOverride?: boolean) => Promise<void>;
  stopRuntime: (sourceId: string) => void;
  startApplicationAudioRuntime: (source: StreamSource, application: { pid: number; path: string; name: string }) => Promise<void>;
  startSystemAudioRuntime: (source: StreamSource) => Promise<void>;
  clearNoiseSuppressionPreference: (sourceId: string) => void;
}

export interface UseSourcesResult {
  selectedSourceId: string | null;
  selectedSourceIds: string[];
  selectedSource: StreamSource | null;
  snapGuides: SourceSnapGuide[];
  selectSource: (sourceId: string | null) => void;
  selectSourceRow: (event: SourceSelectionEvent, sourceId: string) => void;
  selectAllSources: () => void;
  clearSourceSelection: () => void;
  collapsedGroupIds: string[];
  setCollapsedGroupIds: Dispatch<SetStateAction<string[]>>;
  canGroupSelectedSources: boolean;

  sourceMenuOpen: boolean;
  setSourceMenuOpen: Dispatch<SetStateAction<boolean>>;
  sourceActionsMenuOpen: boolean;
  setSourceActionsMenuOpen: Dispatch<SetStateAction<boolean>>;
  sourceMenuTriggerRef: RefObject<HTMLButtonElement | null>;
  sourceActionsTriggerRef: RefObject<HTMLButtonElement | null>;
  sourceClipboardAvailable: boolean;

  browserDialogOpen: boolean;
  setBrowserDialogOpen: Dispatch<SetStateAction<boolean>>;
  browserUrl: string;
  setBrowserUrl: Dispatch<SetStateAction<string>>;
  addBrowserSource: () => void;

  addToActiveScene: (source: StreamSource) => StreamSource;
  reuseSource: (sourceId: string) => void;
  addSceneReference: (referencedScene: StreamScene) => void;
  addText: () => void;
  addColor: () => void;
  addMedia: (kind: MediaKind) => Promise<void>;
  addSlideshow: () => Promise<void>;
  addPresentation: () => Promise<void>;
  addDroppedFiles: (files: File[], target: FileDropTarget) => Promise<void>;
  addSlideshowImage: (sourceId: string) => Promise<void>;
  moveSlideshowImage: (sourceId: string, index: number, direction: -1 | 1) => void;
  removeSlideshowImage: (sourceId: string, index: number) => void;

  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
  updateTextStyle: (sourceId: string, update: (style: StreamTextStyle) => StreamTextStyle) => void;
  toggleSourceLock: (sourceId: string) => void;
  updateSourceTransform: (sourceId: string, key: keyof StreamSource['transform'], rawValue: string) => void;
  fitSource: (source: StreamSource) => void;
  centerSource: (source: StreamSource) => void;
  resetSourceTransform: (source: StreamSource) => void;
  stretchSource: (source: StreamSource) => void;
  updateCaptureCursorMode: (sourceId: string, cursorMode: StreamSource['cursorMode']) => Promise<void>;
  updateSourceSettings: (sourceId: string, settings: Pick<StreamSource, 'volume' | 'muted'>) => void;
  updateSourceMonitoring: (sourceId: string, audioMonitoring: AudioMonitoring) => void;
  updateSourceAudioTrack: (sourceId: string, track: AudioTrack, enabled: boolean) => void;
  updateSourceAudio: (sourceId: string, patch: Partial<Pick<StreamSource, 'volume' | 'muted' | 'balance' | 'audioMonitoring' | 'audioTracks'>>) => void;
  updateBrowserAudio: (sourceId: string, enabled: boolean) => void;
  updateSourceFilters: (sourceId: string, filters: Partial<SourceFilters>) => void;
  updateSourceChromaKey: (sourceId: string, chromaKey: Partial<ChromaKeyFilter>) => void;
  updateSourceCrop: (sourceId: string, crop: Partial<SourceCrop>) => void;
  updateSourceAudioFilters: (sourceId: string, filters: Partial<AudioFilters>) => void;

  toggleMediaPlayback: (sourceId: string) => void;
  restartMediaPlayback: (sourceId: string) => void;
  stopMediaPlayback: (sourceId: string) => void;

  removeSelectedSource: () => void;
  nudgeSelectedSources: (dx: number, dy: number) => void;
  resizeSelectedSources: (dw: number, dh: number) => void;
  copySelectedSource: (sourceId?: string) => void;
  pasteSource: () => Promise<void>;
  moveSource: (sourceId: string, direction: -1 | 1) => void;
  moveSourceTo: (sourceId: string, position: 'top' | 'bottom') => void;
  onReorderSources: (parentId: string | null, orderedIds: string[]) => void;
  groupSelectedSources: () => void;
  ungroupSelectedSource: (sourceId?: string) => void;

  handleStagePointerDown: (event: ReactPointerEvent<HTMLDivElement>, scene: StreamScene) => void;
  handleStagePointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handleStagePointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;

  /** Resets selection, dialogs and the clipboard — called when the active scene collection changes. */
  resetForWorkspaceChange: () => void;
}
