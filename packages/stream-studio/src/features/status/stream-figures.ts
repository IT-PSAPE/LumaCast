import type { StreamRuntimeStats, StreamRuntimeStatus } from '@lumacast/stream-model';

/** The live figures an operator watches. Each is `undefined` when it does not apply right now. */
export interface StreamFigures {
  /** Outgoing kbps; set only while a stream is live. */
  bitrateKbps: number | undefined;
  /** Frames the encoder dropped since the stream started; set only while live. */
  droppedFrames: number | undefined;
  /** Dropped frames as a percentage of the frames due since the stream started; set only while live. */
  droppedPercent: number | undefined;
  /** Frames missed by generated Program captures, across active captures. */
  captureMissedFrames?: number;
  /** New live-video pictures a second in Program; set only while it shows video. */
  fps?: number;
  /** Free space where recordings go; set only while recording. */
  diskFreeBytes: number | undefined;
}

export interface StreamFiguresInput {
  streamStatus: StreamRuntimeStatus;
  streamingStartedAt: number | null;
  frameRate: number;
  recordingActive: boolean;
  runtimeStats: StreamRuntimeStats | null;
  captureMissedFrames?: number;
  fps?: number;
  now: number;
}

/** Pure mapping from the runtime's stream and recording state to the status-bar figures. */
export function computeStreamFigures({ streamStatus, streamingStartedAt, frameRate, recordingActive, runtimeStats, captureMissedFrames, fps, now }: StreamFiguresInput): StreamFigures {
  const live = streamStatus.state === 'live';
  const dropped = live ? streamStatus.droppedFrames ?? 0 : undefined;
  const framesDue = live && streamingStartedAt !== null ? Math.max(0, now - streamingStartedAt) / 1000 * (streamStatus.frameRate ?? frameRate) : 0;
  const disk = recordingActive ? runtimeStats?.diskFreeBytes : undefined;
  return {
    bitrateKbps: live ? streamStatus.bitrateKbps ?? 0 : undefined,
    droppedFrames: dropped,
    droppedPercent: dropped !== undefined && framesDue > 0 ? Math.min(100, dropped / framesDue * 100) : undefined,
    captureMissedFrames: captureMissedFrames || undefined,
    fps: fps === undefined ? undefined : Math.round(fps),
    diskFreeBytes: typeof disk === 'number' ? disk : undefined,
  };
}
