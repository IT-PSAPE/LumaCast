import { createContext, useContext, type MouseEvent as ReactMouseEvent } from 'react';
import type { StreamAPI, StreamProject, StreamScene, StreamSource } from '../../shared/desktop-api';
import type { StreamPlatform } from '../../shared/platform-capabilities';
import type { RuntimeProject } from '../source/source-runtime';
import type { UseCaptureResult } from '../features/capture';
import type { UseSourcesResult } from '../features/sources';
import type { useWorkspace } from '../features/workspace';
import type { useScenes } from '../features/scenes';
import type { useProgram } from '../features/scenes';
import type { useMultiview } from '../features/multiview';
import type { useRecording } from '../features/recording';
import type { useStreaming } from '../features/streaming';
import type { useReplayBuffer } from '../features/replay-buffer';
import type { UseWorkbenchLayoutResult } from '../features/workbench';
import type { useNdi } from './use-ndi';
import type { SourceStatus } from '../source/source-availability';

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
  editorMeterLevels: Record<string, number>;
  editorMediaPlaybackStates: Record<string, { paused: boolean; ended: boolean }>;
  resourceStatuses: Readonly<Record<string, SourceStatus>>;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  clockNow: number;
  recordingDuration: string;
  providerOperationCount: number;
  onThumbnailVisibilityChange: (sceneId: string, visible: boolean) => void;
}

export interface WorkbenchDockActions {
  openSettings: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  openNdiInput: () => void;
  openNdiOutput: () => void;
  openSourceProperties: (sourceId: string) => void;
  startSelectedDestinations: () => void;
  beginProviderOperation: () => () => void;
  /** True while a provider (YouTube/Zoom) operation is in flight, read at call time to avoid stale closures. */
  hasProviderOperations: () => boolean;
  setActionError: (message: string) => void;
}

export interface WorkbenchContextValue {
  api: StreamAPI;
  platform: StreamPlatform;
  working: boolean;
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
