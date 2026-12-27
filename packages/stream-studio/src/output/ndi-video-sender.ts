import { NDI_MAX_SEND_IN_FLIGHT } from '@lumacast/stream-model';
import type { VideoSize } from '../canvas/output-scaling';
import { createNdiFrameWriter, type NdiFrameResult } from './ndi-frame-writer';
import type { NdiVideoWorkerRequest } from './ndi-video-worker';
import { startNdiWorker } from './ndi-worker-start';

const STALL_TIMEOUT_MS = 3_000;

export interface NdiVideoSender {
  /** Queue the Program picture. False means the previous ones are still being sent. */
  send(program: HTMLCanvasElement): boolean;
  /** Whether anyone takes the output. True until the NDI process knows better. */
  readonly receiving: boolean;
  close(): void;
}

/** Reading 1080p pixels back takes half a 60 fps frame, so keep it off the thread that composes Program. */
export async function createNdiVideoSender(port: MessagePort, size: VideoSize, onError: (error: Error) => void): Promise<NdiVideoSender> {
  const worker = typeof VideoFrame === 'function' && typeof OffscreenCanvas === 'function'
    ? await startNdiWorker(() => new Worker(new URL('./ndi-video-worker.ts', import.meta.url), { type: 'module' })) : null;
  let closed = false;
  let inFlight = 0;
  let receiving = true;
  let lastResultAt = 0;
  const fail = (message: string) => { if (!closed) { close(); onError(new Error(message)); } };
  const close = () => { closed = true; worker?.terminate(); port.close(); };
  const onResult = (result: NdiFrameResult) => {
    if (result.type === 'error') { fail(result.message); return; }
    if (result.type === 'receivers') { receiving = result.connected; return; }
    inFlight = Math.max(0, inFlight - 1);
    lastResultAt = performance.now();
  };
  let write: (program: HTMLCanvasElement) => void;
  if (worker) {
    worker.onmessage = ({ data }: MessageEvent<NdiFrameResult>) => onResult(data);
    worker.onerror = (event) => { event.preventDefault(); fail(event.message || 'NDI video output stopped.'); };
    worker.postMessage({ type: 'open', size } satisfies NdiVideoWorkerRequest, [port]);
    write = (program) => {
      const frame = new VideoFrame(program, { timestamp: Math.round(performance.now() * 1000) });
      try { worker.postMessage({ type: 'frame', frame } satisfies NdiVideoWorkerRequest, [frame]); }
      catch (error) { frame.close(); throw error; }
    };
  } else {
    const writeFrame = createNdiFrameWriter(port, document.createElement('canvas'), size, onResult);
    write = (program) => { writeFrame(program).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error))); };
  }
  return {
    close,
    get receiving() { return receiving; },
    send(program) {
      if (closed || program.width < 1 || program.height < 1) return true;
      const now = performance.now();
      if (inFlight >= NDI_MAX_SEND_IN_FLIGHT) {
        if (now - lastResultAt > STALL_TIMEOUT_MS) fail('The NDI utility process did not respond in time.');
        return false;
      }
      if (inFlight === 0) lastResultAt = now;
      inFlight += 1;
      write(program);
      return true;
    },
  };
}
