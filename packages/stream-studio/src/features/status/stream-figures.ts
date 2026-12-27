import type { StreamRuntimeStats, StreamRuntimeStatus } from '@lumacast/stream-model';

/** The live figures an operator watches. Each is `undefined` when it does not apply right now. */
export interface StreamFigures {
  /** Outgoing kbps; set only while a stream is live. */
  bitrateKbps: number | undefined;
  /** Frames the encoder dropped since the stream started; set only while live. */
  droppedFrames: number | undefined;
  /** Frames missed by generated Program captures, across active captures. */
  captureMissedFrames?: number;
  /** New live-video pictures a second in Program; set only while it shows video. */
  fps?: number;
  /** Free space where recordings go; set only while recording. */
  diskFreeBytes: number | undefined;
}

export interface StreamFiguresInput {
  streamStatus: StreamRuntimeStatus;
  recordingActive: boolean;
  runtimeStats: StreamRuntimeStats | null;
  captureMissedFrames?: number;
  fps?: number;
}

/** Pure mapping from the runtime's stream and recording state to the status-bar figures. */
export function computeStreamFigures({ streamStatus, recordingActive, runtimeStats, captureMissedFrames, fps }: StreamFiguresInput): StreamFigures {
  const live = streamStatus.state === 'live';
  const disk = recordingActive ? runtimeStats?.diskFreeBytes : undefined;
  return {
    bitrateKbps: live ? streamStatus.bitrateKbps ?? 0 : undefined,
    droppedFrames: live ? streamStatus.droppedFrames ?? 0 : undefined,
    captureMissedFrames: captureMissedFrames || undefined,
    fps: fps === undefined ? undefined : Math.round(fps),
    diskFreeBytes: typeof disk === 'number' ? disk : undefined,
  };
}
