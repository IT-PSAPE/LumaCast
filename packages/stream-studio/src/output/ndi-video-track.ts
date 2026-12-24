import { createNdiFramePublisher } from './ndi-frame-publisher';
import { ndiVideoRgba, type NdiVideo } from './ndi-media';

export type GeneratorTrack = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
type GeneratorConstructor = new (options: { kind: 'video' }) => GeneratorTrack;

export interface NdiVideoTrack {
  stream: MediaStream;
  push: (frame: NdiVideo) => void;
  black: () => void;
  stop: () => void;
}

/** A track that takes received pictures as they are. Null where the runtime cannot make one. */
export function createNdiGeneratorTrack(): GeneratorTrack | null {
  const Generator = (globalThis as typeof globalThis & { MediaStreamTrackGenerator?: GeneratorConstructor }).MediaStreamTrackGenerator;
  if (typeof Generator !== 'function' || typeof VideoFrame !== 'function') return null;
  try {
    // Some runtimes expose WebCodecs without supporting BGRA buffers.
    const probe = new VideoFrame(Uint8Array.of(0, 0, 0, 255), {
      format: 'BGRA', codedWidth: 1, codedHeight: 1, timestamp: 0,
    });
    probe.close();
    return new Generator({ kind: 'video' });
  } catch { return null; }
}

/** Deliver native pictures directly where supported. Keep only the newest pending one. */
export function createNdiVideoTrack(onError: (error: unknown) => void): NdiVideoTrack {
  const track = createNdiGeneratorTrack();
  if (!track) return canvasTrack();
  let publisher: ReturnType<typeof createNdiFramePublisher>;
  try {
    const stream = new MediaStream([track]);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      track.removeEventListener('ended', ended);
      track.stop();
      publisher.stop();
    };
    const fail = (error: unknown) => {
      if (stopped) return;
      stop();
      onError(error);
    };
    const ended = () => fail(new Error('NDI video output ended unexpectedly.'));
    publisher = createNdiFramePublisher(track.writable.getWriter(), fail);
    track.addEventListener('ended', ended);
    return { stream, stop, push: publisher.push, black: publisher.black };
  } catch {
    track.stop();
    return canvasTrack();
  }
}

/** Canvas capture is the fallback for runtimes without video generators. */
function canvasTrack(): NdiVideoTrack {
  const canvas = document.createElement('canvas');
  canvas.width = 1920; canvas.height = 1080;
  const drawing = canvas.getContext('2d');
  if (!drawing) throw new Error('NDI video cannot be displayed.');
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  let stopped = false;
  return {
    stream,
    stop: () => { stopped = true; track?.stop(); },
    push: (frame) => {
      if (stopped) return;
      const pixels = ndiVideoRgba(frame);
      if (canvas.width !== frame.width) canvas.width = frame.width;
      if (canvas.height !== frame.height) canvas.height = frame.height;
      drawing.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
      track?.requestFrame();
    },
    black: () => {
      if (stopped) return;
      drawing.fillStyle = '#000000';
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      track?.requestFrame();
    },
  };
}
