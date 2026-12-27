import { type Dispatch, type RefObject, type SetStateAction, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { type SelectionModifiers } from '@lumacast/selection';
import { type RotateHandleSide, type SourceBounds, type SourcePoint, type SourceSnapGuide } from '../../source/source-transform';
import { type AudioFilters, type AudioMonitoring, type AudioTrack, type ChromaKeyFilter, type MediaKind, type OnlineVideoCommand, type PresentationProgress, type SourceCrop, type SourceFilters, type StreamProject, type SourceTransform, type StreamScene, type StreamSource, type StreamTextStyle, StreamAPI } from '@lumacast/stream-model';
import type { LibrarySource } from '../../library/source-library-model';
import type { SceneHistoryOptions } from '../../shared/scene-history';
import type { SourceAlignment, SourceDistribution, SourceOrder } from '../../source/source-arrange';
import type { SourceShortcutActions } from '../../source/source-shortcuts';
import type { FileDropTarget } from './file-drop-target';
import type { CanvasEdit } from './use-canvas-edit';

export type SourceSelectionEvent = Pick<SelectionModifiers, 'shiftKey' | 'metaKey' | 'ctrlKey'> & { type?: string };

export interface UseSourcesParams {
  controlOnlineVideo: (runtimeId: string, command: OnlineVideoCommand | { type: 'toggle' }) => void;
  api: StreamAPI;
  project: StreamProject | null;
  projectRef: RefObject<StreamProject | null>;
  /** Stable identity for the active collection/profile pair; guards async file drops across workspace switches. */
  workspaceKey: string;
  allSources: StreamSource[];
  activeScene: StreamScene | null;
  liveScene: StreamScene | null;
  programProject: StreamProject | null;
  /** The active scene is being edited away from Program, with Studio Mode off. */
  sceneEditing?: boolean;
  /** Runtime IDs visible in the committed Program snapshot. */
  programSourceIds?: ReadonlySet<string>;
  setProjectValue: (update: (current: StreamProject) => StreamProject, options?: SceneHistoryOptions) => void;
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

export interface UseSourcesResult extends SourceShortcutActions {
  selectedSourceId: string | null;
  snapGuides: SourceSnapGuide[];
  /** Where dropping the sources dragged with the copy key places their copies, relative to the originals. */
  copyOffset: SourcePoint | null;
  /** The box being dragged over the canvas to select sources, in canvas pixels. */
  marquee: SourceBounds | null;
  /** The selection box while it is being rotated. */
  rotating: { transform: SourceTransform; side: RotateHandleSide } | null;
  /** The source whose text or crop is being edited on the canvas. */
  canvasEdit: CanvasEdit | null;
  editSourceText: (text: string) => void;
  /** Puts back the text from before the edit and ends it. */
  cancelSourceText: () => void;
  selectSource: (sourceId: string | null) => void;
  selectSourceRow: (event: SourceSelectionEvent, sourceId: string) => void;
  setCollapsedGroupIds: Dispatch<SetStateAction<string[]>>;

  sourceMenuOpen: boolean;
  sourceActionsMenuOpen: boolean;
  setSourceActionsMenuOpen: Dispatch<SetStateAction<boolean>>;
  sourceMenuTriggerRef: RefObject<HTMLButtonElement | null>;
  sourceActionsTriggerRef: RefObject<HTMLButtonElement | null>;

  addBrowserSource: (url: string) => void;
  addOnlineVideo: (link: string) => void;
  /** Set while a presentation is being converted; `total` is 0 until its slides are counted. */
  presentationProgress: PresentationProgress | null;

  addToActiveScene: (source: StreamSource) => StreamSource;
  renameLibrarySource: (entry: LibrarySource, name: string) => void;
  deleteLibrarySource: (entry: LibrarySource) => void;
  reuseSource: (sourceId: string) => void;
  addSceneReference: (referencedScene: StreamScene) => void;
  addText: () => void;
  addColor: () => void;
  addMedia: (kind: MediaKind) => Promise<void>;
  addSlideshow: () => Promise<void>;
  addPresentation: () => Promise<void>;
  addDroppedFiles: (files: File[], target: FileDropTarget) => Promise<void>;
  addSlideshowImage: (sourceId: string) => Promise<void>;
  moveSlideshowImage: (sourceId: string, index: number, target: number) => void;
  removeSlideshowImage: (sourceId: string, index: number) => void;

  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
  updateTextStyle: (sourceId: string, update: (style: StreamTextStyle) => StreamTextStyle) => void;
  toggleSourceLock: (sourceId: string) => void;
  updateSourceTransform: (sourceId: string, key: keyof StreamSource['transform'], rawValue: string) => void;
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

  moveSource: (sourceId: string, direction: -1 | 1) => void;
  moveSourceTo: (sourceId: string, position: 'top' | 'bottom') => void;
  onReorderSources: (parentId: string | null, orderedIds: string[]) => void;
  orderSelectedSources: (order: SourceOrder) => void;
  alignSelectedSources: (alignment: SourceAlignment) => void;
  distributeSelectedSources: (direction: SourceDistribution) => void;

  handleStagePointerDown: (event: ReactPointerEvent<HTMLDivElement>, scene: StreamScene) => void;
  handleStagePointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handleStagePointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handleStageDoubleClick: (event: ReactMouseEvent<HTMLDivElement>, scene: StreamScene) => void;
  /** Returns the sources under the pointer, front to back. */
  handleStageContextMenu: (event: ReactMouseEvent<HTMLDivElement>, scene: StreamScene) => StreamSource[];

  /** Resets selection, dialogs and the clipboard — called when the active scene collection changes. */
  resetForWorkspaceChange: () => void;
}
