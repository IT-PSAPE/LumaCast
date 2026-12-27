import type { NdiReceiveBandwidth, NdiSendSettings, NdiSource } from '@lumacast/stream-model';

/** `startReceive` and `startSend` each arrive with the session's media port. */
export type NdiHostCommand =
  | { requestId: string; type: 'discover' }
  | { requestId: string; type: 'startReceive'; source: NdiSource; includeAudio: boolean; bandwidth: NdiReceiveBandwidth }
  | { requestId: string; type: 'stopReceive'; receiverId: string }
  | { requestId: string; type: 'startSend'; settings: NdiSendSettings }
  | { requestId: string; type: 'sendAudio'; senderName: string; sampleRate: number; channels: number; samplesPerChannel: number; data: Float32Array }
  | { requestId: string; type: 'stopSend'; senderName: string }
  | { requestId: string; type: 'destroy' };

export type NdiHostReply =
  | { requestId: string; ok: true; value: unknown }
  | { requestId: string; ok: false; error: string };
