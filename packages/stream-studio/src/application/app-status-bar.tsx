import { StatusBar, StatusDot, StatusFigures } from '@lumacast/ui';
import { describeChunkHealth, type StreamHealth } from '../features/streaming';
import type { StreamFigures } from '../features/status';
import type { StreamProject, StreamRuntimeStats, StreamRuntimeStatus } from '@lumacast/stream-model';

export interface AppStatusBarProps {
  output: StreamProject['output'];
  working: boolean;
  streamStatus: StreamRuntimeStatus;
  streamDuration: string;
  reconnectCount: number;
  recording: { startedAt: number | null; pausedAt: number | null; finalizing: boolean; duration: string };
  runtimeStats: StreamRuntimeStats | null;
  /** Bitrate, dropped frames and free disk from `useStreamFigures`; absent figures are left out. */
  figures?: StreamFigures;
  /** Encode-pipeline health per output; absent when not streaming. */
  streamHealth?: StreamHealth;
}

const MEGABYTE = 1024 * 1024;

export function AppStatusBar({ output, working, streamStatus, streamDuration, reconnectCount, recording, runtimeStats, figures, streamHealth = {} }: AppStatusBarProps) {
  const health = Object.values(streamHealth);
  const unhealthy = health.find((snapshot) => snapshot.stalled || snapshot.backpressure);
  const diagnostics = health.length > 0 ? health.map(describeChunkHealth).join(' | ') : undefined;
  const idle = !working && recording.startedAt === null && !recording.finalizing
    && streamStatus.state !== 'connecting' && streamStatus.state !== 'live' && streamStatus.state !== 'error';
  const scaled = output.baseWidth !== output.width || output.baseHeight !== output.height;
  return (
    <StatusBar label="Stream status">
      <StatusBar.Start>
        {streamStatus.state === 'error' && <StatusBar.Item tone="error">Error</StatusBar.Item>}
        {working && <StatusBar.Item tone="warning">Working…</StatusBar.Item>}
        {streamStatus.state === 'connecting' && <StatusBar.Item tone="warning">Connecting</StatusBar.Item>}
        {streamStatus.state === 'live' && <StatusBar.Item title={diagnostics}>LIVE {streamDuration}</StatusBar.Item>}
        {unhealthy && <StatusBar.Item tone="warning">{describeChunkHealth(unhealthy)}</StatusBar.Item>}
        {reconnectCount > 0 && <StatusBar.Item>Reconnects: {reconnectCount}</StatusBar.Item>}
        {recording.finalizing
          ? <StatusBar.Item>REC Finalizing</StatusBar.Item>
          : recording.startedAt !== null
            ? <StatusBar.Item>{recording.pausedAt === null ? 'REC' : 'REC Paused'} {recording.duration}</StatusBar.Item>
            : null}
        {idle && <StatusBar.Item><StatusDot tone="success" />Ready</StatusBar.Item>}
      </StatusBar.Start>
      <StatusBar.End>
        {scaled ? <>
          <StatusBar.Item>Canvas {output.baseWidth} × {output.baseHeight}</StatusBar.Item>
          <StatusBar.Divider />
          <StatusBar.Item>Output {output.width} × {output.height}</StatusBar.Item>
        </> : <StatusBar.Item>Canvas {output.width} × {output.height}</StatusBar.Item>}
        <StatusBar.Divider />
        <StatusFigures
          bitrateKbps={figures?.bitrateKbps}
          droppedFrames={figures?.droppedFrames}
          droppedPercent={figures?.droppedPercent}
          diskFreeBytes={figures?.diskFreeBytes}
          cpuPercent={runtimeStats?.cpuPercent}
          memoryBytes={runtimeStats ? runtimeStats.memoryMb * MEGABYTE : undefined}
          fps={output.frameRate}
        />
      </StatusBar.End>
    </StatusBar>
  );
}
