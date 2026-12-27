export interface NdiSource {
  name: string;
  urlAddress?: string;
}

export type NdiFrame = {
  kind: 'video';
  /** I422 is a Y plane, then half-width U and V planes, in limited range. An addon built before it sends BGRA and no format. */
  format?: 'BGRA' | 'I422';
  width: number;
  height: number;
  /** Bytes in a row of the first plane. */
  stride: number;
  frameRateN: number;
  frameRateD: number;
  data: Uint8Array;
} | {
  kind: 'audio';
  sampleRate: number;
  channels: number;
  samplesPerChannel: number;
  channelStrideBytes: number;
  data: Float32Array;
};

export interface NdiSendSettings {
  senderName: string;
  width: number;
  height: number;
  frameRateN: number;
  frameRateD: number;
}

export interface NdiProgramFrame {
  width: number;
  height: number;
  /** The byte order of the pixels, which the browser chooses. */
  format: 'RGBA' | 'BGRA';
  /** Tightly packed. */
  data: Uint8Array;
}

/**
 * Frames travel on a port between the renderer and the NDI process, so neither
 * the main process nor the context bridge copies them. The window receives the
 * port in an `ndi-media-port` message carrying the session ID.
 */
export type NdiReceivePortMessage = { type: 'frame'; frame: NdiFrame } | { type: 'error'; message: string };
/** Acknowledges one video frame. The NDI process holds only the newest picture until then. */
export type NdiReceivePortReply = { type: 'video-received' };
export type NdiSendPortMessage = { type: 'video'; frame: NdiProgramFrame };
/** `receivers` says whether anyone takes the output, each time that changes. */
export type NdiSendPortReply = { type: 'video-sent' } | { type: 'receivers'; connected: boolean } | { type: 'error'; message: string };

/** `lowest` is the sender's small picture, for a preview. A live source always takes `highest`. */
export type NdiReceiveBandwidth = 'highest' | 'lowest';

/** Receivers that may run at a time. Counted apart, so a preview can never keep a live source from starting. */
export const NDI_MAX_RECEIVERS: Record<NdiReceiveBandwidth, number> = { highest: 8, lowest: 2 };
/** Received pictures that may await acknowledgement. */
export const NDI_MAX_RECEIVE_IN_FLIGHT = 2;
/** A sent picture takes about two 60 fps frames to read back and convert, so a third keeps the rate. */
export const NDI_MAX_SEND_IN_FLIGHT = 3;

/** Optional native feature. Camera and streaming functions do not depend on NDI. */
export interface StreamNdiAPI {
  discover(): Promise<NdiSource[]>;
  startReceive(source: NdiSource, includeAudio?: boolean, bandwidth?: NdiReceiveBandwidth): Promise<string>;
  stopReceive(id: string): Promise<void>;
  startSend(settings: NdiSendSettings): Promise<string>;
  sendAudio(id: string, frame: { data: Float32Array; sampleRate: number; channels: number; samplesPerChannel: number }): Promise<void>;
  stopSend(id: string): Promise<void>;
}
