import { StatusBar, StatusDot } from '@lumacast/ui';
import { describeChunkHealth, type StreamHealth } from '../features/streaming';
import type { StreamProject, StreamRuntimeStats, StreamRuntimeStatus } from '../../shared/desktop-api';

export interface AppStatusBarProps {
  output: StreamProject['output'];
  working: boolean;
  streamStatus: StreamRuntimeStatus;
  streamDuration: string;
  reconnectCount: number;
  recording: { startedAt: number | null; pausedAt: number | null; finalizing: boolean; duration: string };
  runtimeStats: StreamRuntimeStats | null;
  /** Encode-pipeline health per output; absent when not streaming. */
  streamHealth?: StreamHealth;
}

export function AppStatusBar({ output, working, streamStatus, streamDuration, reconnectCount, recording, runtimeStats, streamHealth = {} }: AppStatusBarProps) {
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
        {streamStatus.state === 'live' && <StatusBar.Item title={diagnostics}>LIVE {streamDuration} · {streamStatus.bitrateKbps ?? 0} kb/s{streamStatus.droppedFrames ? ` · ${streamStatus.droppedFrames} dropped` : ''}</StatusBar.Item>}
        {unhealthy && <StatusBar.Item tone="warning">{describeChunkHealth(unhealthy)}</StatusBar.Item>}
        {reconnectCount > 0 && <StatusBar.Item>Reconnects: {reconnectCount}</StatusBar.Item>}
        {recording.finalizing
          ? <StatusBar.Item>REC Finalizing</StatusBar.Item>
          : recording.startedAt !== null
            ? <StatusBar.Item>{recording.pausedAt === null ? 'REC' : 'REC Paused'} {recording.duration}</StatusBar.Item>
            : null}
        {idle && <StatusBar.Item icon={<StatusDot tone="success" />}>Ready</StatusBar.Item>}
      </StatusBar.Start>
      <StatusBar.End>
        {scaled ? <>
          <StatusBar.Item>Canvas {output.baseWidth} × {output.baseHeight}</StatusBar.Item>
          <StatusBar.Divider />
          <StatusBar.Item>Output {output.width} × {output.height}</StatusBar.Item>
          <StatusBar.Divider />
        </> : <StatusBar.Item>Canvas {output.width} × {output.height}</StatusBar.Item>}
        <StatusBar.Item>{output.frameRate} FPS</StatusBar.Item>
        {runtimeStats && <>
          <StatusBar.Divider />
          <StatusBar.Item>CPU {Math.round(runtimeStats.cpuPercent)}%</StatusBar.Item>
        </>}
      </StatusBar.End>
    </StatusBar>
  );
}
