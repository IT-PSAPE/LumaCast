import { setTrackFrameRate } from '../canvas/track-frame-rate';
import { readNdiPort, type NdiReceiveHandlers } from './ndi-port-reader';
import type { NdiReceiveWorkerReply, NdiReceiveWorkerRequest } from './ndi-receive-worker';
import { createNdiGeneratorTrack, createNdiVideoTrack } from './ndi-video-track';
import { startNdiWorker } from './ndi-worker-start';

export interface NdiVideoReceiver {
  stream: MediaStream;
  black: () => void;
  stop: () => void;
}

/**
 * Turn the pictures arriving on a port into a track. A 1080p60 source is hundreds of megabytes a second, so a worker
 * receives them: the interface cannot hold them up, and they cannot hold up the interface.
 */
export async function createNdiVideoReceiver(port: MessagePort, handlers: NdiReceiveHandlers): Promise<NdiVideoReceiver> {
  const worker = typeof VideoFrame === 'function'
    ? await startNdiWorker(() => new Worker(new URL('./ndi-receive-worker.ts', import.meta.url), { type: 'module' })) : null;
  const track = worker && createNdiGeneratorTrack();
  if (!worker || !track) {
    worker?.terminate();
    return receiveInline(port, handlers);
  }
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    track.removeEventListener('ended', ended);
    track.stop();
    worker.terminate();
  };
  const fail = (error: Error) => {
    if (stopped) return;
    stop();
    handlers.onError(error);
  };
  const ended = () => fail(new Error('NDI video output ended unexpectedly.'));
  track.addEventListener('ended', ended);
  worker.onmessage = ({ data }: MessageEvent<NdiReceiveWorkerReply>) => {
    if (stopped) return;
    if (data.type === 'error') fail(new Error(data.message));
    else if (data.type === 'audio') handlers.onAudio(data.frame);
    else {
      setTrackFrameRate(track, data.frameRate);
      handlers.onSignal(data.frameRate);
    }
  };
  worker.onerror = (event) => { event.preventDefault(); fail(new Error(event.message || 'NDI receiving stopped.')); };
  const { writable } = track;
  worker.postMessage({ type: 'open', writable } satisfies NdiReceiveWorkerRequest, [writable, port]);
  return {
    stream: new MediaStream([track]),
    stop,
    black: () => { if (!stopped) worker.postMessage({ type: 'black' } satisfies NdiReceiveWorkerRequest); },
  };
}

function receiveInline(port: MessagePort, handlers: NdiReceiveHandlers): NdiVideoReceiver {
  const video = createNdiVideoTrack((error) => handlers.onError(error instanceof Error ? error : new Error(String(error))));
  readNdiPort(port, video.push, handlers);
  return { stream: video.stream, black: video.black, stop: () => { port.close(); video.stop(); } };
}
