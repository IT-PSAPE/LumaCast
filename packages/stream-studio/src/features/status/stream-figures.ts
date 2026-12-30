import type { StreamRuntimeStats, StreamRuntimeStatus } from '@lumacast/stream-model';
import type { CapturePurpose } from '../../output/program-video-capture';

/** The live figures an operator watches. Each is `undefined` when it does not apply right now. */
export interface StreamFigures {
  /** Outgoing kbps; set only while a stream is live. */
  bitrateKbps: number | undefined;
  /** Frames the stream lost, on the way to its encoder or in it; set only while live. */
  droppedFrames: number | undefined;
  /** Frames the recording lost; set only while it runs. */
  recordingDroppedFrames?: number;
  /** Frames the replay buffer lost; set only while it runs. */
  replayDroppedFrames?: number;
  /** New live-video pictures a second in Program; set only while it shows video. */
  fps?: number;
  /** Free space where recordings go; set only while recording. */
  diskFreeBytes: number | undefined;
}

export interface StreamFiguresInput {
  streamStatus: StreamRuntimeStatus;
  recordingActive: boolean;
  runtimeStats: StreamRuntimeStats | null;
  /** Frames the active captures for one purpose have missed. Undefined while there is none. */
  missedFrames: (purpose: CapturePurpose) => number | undefined;
  fps?: number;
}

/** Pure mapping from the runtime's stream and recording state to the status-bar figures. */
export function computeStreamFigures({ streamStatus, recordingActive, runtimeStats, missedFrames, fps }: StreamFiguresInput): StreamFigures {
  const live = streamStatus.state === 'live';
  const disk = recordingActive ? runtimeStats?.diskFreeBytes : undefined;
  return {
    bitrateKbps: live ? streamStatus.bitrateKbps ?? 0 : undefined,
    droppedFrames: live ? (streamStatus.droppedFrames ?? 0) + (missedFrames('stream') ?? 0) : undefined,
    recordingDroppedFrames: missedFrames('recording'),
    replayDroppedFrames: missedFrames('replay'),
    fps: fps === undefined ? undefined : Math.round(fps),
    diskFreeBytes: typeof disk === 'number' ? disk : undefined,
  };
}
