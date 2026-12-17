import { createContext, useContext, type RefObject } from 'react';
import type { MenubarMenu } from '@lumacast/ui';
import type { StreamAPI, StreamPlatform, StreamRuntimeStats, VideoEncoderFamily } from '@lumacast/stream-model';
import type { useHotkeys } from '../features/hotkeys';
import type { useFileDrop } from '../features/sources';
import type { StreamFigures } from '../features/status';
import type { RuntimeProject, RuntimeSource } from '../source/source-runtime';
import type { ProgramControlsProps } from './program-controls';
import type { ProgramHost } from './program-host';

/** How the provider treats Studio Mode: follow the project's stored preference, or always show Preview and Program. */
export type StudioModeOption = 'toggle' | 'always';

/** The canvases, runtime projects and media the monitors draw from. Supplied by the studio provider. */
export interface MonitorStageSources {
  previewCanvasRef: RefObject<HTMLCanvasElement | null>;
  /** Holds the always-mounted Program canvas; the Program monitor shows it. */
  programHost: ProgramHost;
  runtimeProgramProject: RuntimeProject;
  runtimeOutgoingProject: RuntimeProject | null;
  runtimeSources: RuntimeSource[];
  previewMediaSourceIds: ReadonlySet<string>;
  mediaElements: Map<string, HTMLMediaElement>;
  slides: ProgramControlsProps['slides'];
  modifierLabel: string;
}

export interface StreamStudioSettings {
  open: boolean;
  openerRef: RefObject<HTMLButtonElement | null>;
  close: () => void;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
  monitorDeviceSelectionSupported: boolean;
}

/**
 * What the studio provider offers an app shell on top of the workbench context. Unlike that context it exists while
 * the project is still loading, so a shell can draw its loading and error screens from it.
 */
export interface StreamStudioContextValue {
  api: StreamAPI;
  /** The name of the app hosting the studio, for text the operator sees. */
  appName: string;
  platform: StreamPlatform;
  /** True once the project has loaded and `useWorkbenchContext()` can be used. */
  ready: boolean;
  loadingError: string;
  retryLoad: () => void;
  studioMode: StudioModeOption;
  /** The application menu model (hamburger menu on Windows and Linux, native on macOS once `useStreamApplicationMenu` runs). */
  appMenus: MenubarMenu[];
  hotkeys: ReturnType<typeof useHotkeys>;
  settings: StreamStudioSettings;
  fileDrop: { isDragActive: boolean; handlers: Omit<ReturnType<typeof useFileDrop>, 'isDragActive'> };
  /** The Program canvas, mounted for the provider's whole life once `ready`; the same element however monitors come and go. */
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  /** Null until `ready`. */
  monitor: MonitorStageSources | null;
  streamDuration: string;
  runtimeStats: StreamRuntimeStats | null;
  figures: StreamFigures;
  /** Opens Settings: the provider's own state, or the app's `onOpenSettings` when it has one. */
  openSettings: (opener?: HTMLButtonElement | null) => void;
  /** A mounted channel list calls this and calls the returned function when it unmounts; its cards then show output failures. */
  registerChannelList: () => () => void;
  setWindowShortcutsEnabled: (enabled: boolean) => void;
}

export const StreamStudioContext = createContext<StreamStudioContextValue | null>(null);

export function useStreamStudio(): StreamStudioContextValue {
  const value = useContext(StreamStudioContext);
  if (!value) throw new Error('useStreamStudio must be used inside a StreamStudioProvider.');
  return value;
}

/** The monitors' inputs; only valid once the studio is `ready`. */
export function useMonitorSources(): MonitorStageSources {
  const { monitor } = useStreamStudio();
  if (!monitor) throw new Error('The monitors can only be used once the studio has loaded.');
  return monitor;
}

/** Live figures for a status bar: bitrate, dropped frames and free disk space, each `undefined` when it does not apply. */
export function useStreamFigures(): StreamFigures {
  return useStreamStudio().figures;
}
