import { createContext, useContext, useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { StreamAPI, StreamRuntimeStats } from '@lumacast/stream-model';
import type { useRecording } from '../features/recording';
import { readPictureRate } from '../canvas/picture-rate';
import { computeStreamFigures, getProgramCaptureMisses, useRuntimeStats, type StreamFigures } from '../features/status';
import type { useStreaming } from '../features/streaming';
import { recordingElapsedTime } from '../output/recording-controls';
import { formatElapsed } from '../shared/format-elapsed';

const CLOCK_INTERVAL_MS = 500;

/** Everything that changes with time alone: the shared clock, elapsed times and polled figures. */
export interface LiveFigures {
  clockNow: number;
  recordingDuration: string;
  streamDuration: string;
  runtimeStats: StreamRuntimeStats | null;
  figures: StreamFigures;
}

const LiveFiguresContext = createContext<LiveFigures | null>(null);

/**
 * Owns the clock and the stats poll. They tick for as long as the studio is mounted, so they live below the studio
 * provider: `children` keeps its identity across a tick and only components that call `useLiveFigures` render.
 */
export function LiveFiguresProvider({ api, statsEnabled, recording, streaming, frameRate, programCanvasRef, children }: {
  api: StreamAPI;
  statsEnabled: boolean;
  recording: Pick<ReturnType<typeof useRecording>, 'recordingStartedAt' | 'recordingPausedAt' | 'recordingAccumulatedPauseMs'>;
  streaming: Pick<ReturnType<typeof useStreaming>, 'streamStatus' | 'streamingStartedAt' | 'outputStartedAt'>;
  frameRate: number;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  children: ReactNode;
}) {
  const [clockNow, setClockNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);
  const { runtimeStats } = useRuntimeStats({ api, enabled: statsEnabled });

  const { recordingStartedAt, recordingPausedAt, recordingAccumulatedPauseMs } = recording;
  const { streamStatus, streamingStartedAt, outputStartedAt } = streaming;
  const value: LiveFigures = {
    clockNow,
    recordingDuration: formatElapsed(recordingStartedAt === null ? 0 : recordingElapsedTime(clockNow, recordingPausedAt, recordingAccumulatedPauseMs) - recordingStartedAt, 'full'),
    streamDuration: formatElapsed(streamingStartedAt === null ? 0 : clockNow - streamingStartedAt, 'full'),
    runtimeStats,
    figures: computeStreamFigures({
      captureMissedFrames: getProgramCaptureMisses(programCanvasRef.current).total,
      fps: readPictureRate(programCanvasRef.current),
      streamStatus,
      streamingStartedAt: streamStatus.outputId ? outputStartedAt[streamStatus.outputId] ?? streamingStartedAt : streamingStartedAt,
      frameRate, recordingActive: recordingStartedAt !== null, runtimeStats, now: clockNow,
    }),
  };
  return <LiveFiguresContext.Provider value={value}>{children}</LiveFiguresContext.Provider>;
}

/** Renders the caller about twice a second. Call it in the smallest component that shows a figure. */
export function useLiveFigures(): LiveFigures {
  const value = useContext(LiveFiguresContext);
  if (!value) throw new Error('useLiveFigures must be used inside a StreamStudioProvider.');
  return value;
}

/** Live figures for a status bar: bitrate, dropped frames, video frame rate and free disk space, each `undefined` when it does not apply. */
export function useStreamFigures(): StreamFigures {
  return useLiveFigures().figures;
}
