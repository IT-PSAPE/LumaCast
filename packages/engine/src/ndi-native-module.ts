import type { NdiSharedTextureHandle, NdiGpuFrameResult } from '@lumacast/protocol';
export interface NdiSenderConfig {
  senderName: string;
  width: number;
  height: number;
  withAlpha: boolean;
  frameRateN?: number;
  frameRateD?: number;
}

export interface NdiRuntimeInfo {
  loaded: boolean;
  path: string | null;
  asyncVideoSend: boolean;
  audioSend: boolean;
}

export interface NdiNativeModule {
  getSharedTextureSupport?: () => boolean;
  getSharedTextureReceiver?: () => string;
  discardSharedTexture?: (handle: NdiSharedTextureHandle) => void;
  sendSharedTextureFrame?: (name: string, handle: NdiSharedTextureHandle, width: number, height: number, format: string) => Promise<NdiGpuFrameResult>;
  replaySharedTextureFrame?: (name: string) => Promise<NdiGpuFrameResult>;
  initializeSender: (config: NdiSenderConfig) => void;
  sendRgbaFrame: (senderName: string, buffer: Uint8Array, width: number, height: number) => void;
  // Only present when the loaded NDI runtime exports NDIlib_send_send_audio_v2.
  sendAudioFrame?: (
    senderName: string,
    samples: Float32Array,
    sampleRate: number,
    channels: number,
    samplesPerChannel: number,
  ) => void;
  /** Cumulative frames evicted from this sender's native audio queue. */
  getDroppedAudioFrames?: (senderName: string) => number;
  getSenderConnections?: (senderName: string, timeoutMs?: number) => number;
  // Polls the NDI tally signal from receivers. Optional because older NDI
  // runtimes / older builds of the addon don't expose it.
  getSenderTally?: (
    senderName: string,
    timeoutMs?: number,
  ) => { onProgram: boolean; onPreview: boolean } | null;
  destroySender: (senderName?: string) => void;
  getRuntimeInfo?: () => NdiRuntimeInfo;
  getAddonInfo?: () => { path: string | null };
}

export function defaultNdiModuleLoader(): NdiNativeModule {
  return require('@lumacast/ndi-native') as NdiNativeModule;
}
