import type { NdiFrame, NdiReceivePortMessage, NdiReceivePortReply } from '@lumacast/stream-model';
import type { NdiVideo } from './ndi-media';

const SIGNAL_INTERVAL_MS = 250;

export interface NdiReceiveHandlers {
  /** At the first picture, at a new rate, and a few times a second while pictures keep coming. */
  onSignal: (frameRate: number) => void;
  onAudio: (frame: Extract<NdiFrame, { kind: 'audio' }>) => void;
  onError: (error: Error) => void;
}

/** Take frames from the NDI process. Runs in the receive worker, or inline without one. */
export function readNdiPort(port: MessagePort, push: (frame: NdiVideo) => void, { onSignal, onAudio, onError }: NdiReceiveHandlers): void {
  let lastRate = 0;
  let lastSignal = -Infinity;
  port.onmessage = ({ data }: MessageEvent<NdiReceivePortMessage>) => {
    try {
      if (data.type === 'error') throw new Error(data.message);
      const { frame } = data;
      if (frame.kind === 'audio') { onAudio(frame); return; }
      port.postMessage({ type: 'video-received' } satisfies NdiReceivePortReply);
      push(frame);
      const rate = frame.frameRateN / frame.frameRateD || 0;
      const now = performance.now();
      if (rate === lastRate && now - lastSignal < SIGNAL_INTERVAL_MS) return;
      lastRate = rate;
      lastSignal = now;
      onSignal(rate);
    } catch (error) { onError(error instanceof Error ? error : new Error(String(error))); }
  };
  port.addEventListener('close', () => onError(new Error('The NDI utility process stopped.')));
}
