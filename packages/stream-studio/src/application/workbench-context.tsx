import { createContext, useContext, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { OnlineVideoCommand, StreamAPI, StreamProject, StreamScene, StreamSource, StreamPlatform } from '@lumacast/stream-model';
import type { MeterLevels } from '../audio/meter-levels';
import type { RuntimeProject } from '../source/source-runtime';
import type { AddSourceMenuActions } from '../docks/sources-dock-model';
import type { UseCaptureResult } from '../features/capture';
import type { UseSourcesResult } from '../features/sources';
import type { useWorkspace } from '../features/workspace';
import type { useScenes } from '../features/scenes';
import type { useProgram } from '../features/scenes';
import type { useMultiview } from '../features/multiview';
import type { useRecording } from '../features/recording';
import type { useStreaming } from '../features/streaming';
import type { useReplayBuffer } from '../features/replay-buffer';
import type { UsePlaylistsResult } from '../features/playlists';
import type { UseWorkbenchLayoutResult } from '../features/workbench';
import type { useNdi } from './use-ndi';
import type { SourceStatus } from '../source/source-availability';
import type { PreviewMediaPlaybackState } from '../source/media-playback';

export interface WorkbenchDockFeatures {
  workspace: ReturnType<typeof useWorkspace>;
  sources: UseSourcesResult;
  capture: UseCaptureResult;
  scenes: ReturnType<typeof useScenes>;
  program: ReturnType<typeof useProgram>;
  multiview: ReturnType<typeof useMultiview>;
  recording: ReturnType<typeof useRecording>;
  streaming: ReturnType<typeof useStreaming>;
  replayBuffer: ReturnType<typeof useReplayBuffer>;
  ndi: ReturnType<typeof useNdi>;
  playlists: UsePlaylistsResult;
}

export interface WorkbenchDockRuntime {
  project: StreamProject;
  activeScene: StreamScene;
  liveScene: StreamScene;
  allSources: StreamSource[];
  runtimeDraftProject: RuntimeProject;
  visibleEditorSources: readonly StreamSource[];
  visibleDraftSourceIds: ReadonlySet<string>;
  programSourceIds: ReadonlySet<string>;
  editorRuntimes: ReadonlyMap<string, MediaStream>;
  editorMediaElements: ReadonlyMap<string, HTMLMediaElement>;
  editorMeterLevels: MeterLevels;
  editorMediaPlaybackStates: Record<string, { paused: boolean; ended: boolean }>;
  /** Runtime-keyed silent Preview audition decoders, overlaid only on Preview. */
  previewVideoElements: ReadonlyMap<string, HTMLVideoElement>;
  /** Logical source IDs visible in the active Studio Preview scene. */
  previewOriginSourceIds: ReadonlySet<string>;
  /** Logical-source projections consumed by the unified Preview toolbar transport. */
  editorPreviewMediaElements: ReadonlyMap<string, HTMLMediaElement>;
  editorPreviewMediaPlaybackStates: Record<string, PreviewMediaPlaybackState>;
  resourceStatuses: Readonly<Record<string, SourceStatus>>;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  providerOperationCount: number;
  onThumbnailVisibilityChange: (sceneId: string, visible: boolean) => void;
}

export interface WorkbenchDockActions {
  openSettings: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  hostFeeds: NonNullable<AddSourceMenuActions['hostFeeds']>;
  openNdiOutput: () => void;
  openSourceProperties: (sourceId: string) => void;
  startSelectedDestinations: () => void;
  beginProviderOperation: () => () => void;
  /** True while a provider (YouTube/Zoom) operation is in flight, read at call time to avoid stale closures. */
  hasProviderOperations: () => boolean;
  setActionError: (message: string) => void;
  startPreviewPlayback: (sourceId: string) => void;
  togglePreviewPlayback: (sourceId: string) => void;
  restartPreviewPlayback: (sourceId: string) => void;
  stopPreviewPlayback: (sourceId: string) => void;
  /** Plays an online video, which Program and Preview share. Takes a runtime source ID. */
  controlOnlineVideo: (runtimeId: string, command: OnlineVideoCommand | { type: 'toggle' }) => void;
}

export interface WorkbenchContextValue {
  api: StreamAPI;
  platform: StreamPlatform;
  working: boolean;
  /** Who controls the studio while the operator at this machine does not; see the provider's `lockedReason`. */
  lockedReason?: string | null;
  lockNotice?: ReactNode;
  workbench: UseWorkbenchLayoutResult;
  features: WorkbenchDockFeatures;
  runtime: WorkbenchDockRuntime;
  actions: WorkbenchDockActions;
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

export const WorkbenchProvider = WorkbenchContext.Provider;

/** The workbench's shared feature objects, runtime scope and actions, so docks and dialogs do not need a prop per feature. */
export function useWorkbenchContext(): WorkbenchContextValue {
  const value = useContext(WorkbenchContext);
  if (!value) throw new Error('useWorkbenchContext must be used inside a WorkbenchProvider.');
  return value;
}
