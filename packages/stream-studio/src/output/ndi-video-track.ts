import type { NdiFrame } from '@lumacast/stream-model';
import { ndiVideoRgba, validateNdiVideo } from './ndi-media';

type Video = Extract<NdiFrame, { kind: 'video' }>;
type GeneratorTrack = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
type GeneratorConstructor = new (options: { kind: 'video' }) => GeneratorTrack;
type Picture = Video | { kind: 'black'; width: number; height: number };

export interface NdiVideoTrack {
  stream: MediaStream;
  push: (frame: Video) => void;
  black: () => void;
  stop: () => void;
}

/** Deliver native BGRA directly where supported. Keep only the newest pending picture. */
export function createNdiVideoTrack(onError: (error: unknown) => void): NdiVideoTrack {
  const Generator = (globalThis as typeof globalThis & { MediaStreamTrackGenerator?: GeneratorConstructor }).MediaStreamTrackGenerator;
  if (typeof Generator === 'function' && typeof VideoFrame === 'function') {
    let track: GeneratorTrack | undefined;
    let writer: WritableStreamDefaultWriter<VideoFrame> | undefined;
    try {
      // Some runtimes expose WebCodecs without supporting BGRA buffers.
      const probe = new VideoFrame(Uint8Array.of(0, 0, 0, 255), {
        format: 'BGRA', codedWidth: 1, codedHeight: 1, timestamp: 0,
      });
      probe.close();
      track = new Generator({ kind: 'video' });
      writer = track.writable.getWriter();
      const stream = new MediaStream([track]);
      return generatedTrack(stream, track, writer, onError);
    } catch {
      track?.stop();
      if (writer) void writer.close().catch(() => undefined);
    }
  }
  return canvasTrack();
}

function generatedTrack(
  stream: MediaStream, track: GeneratorTrack, writer: WritableStreamDefaultWriter<VideoFrame>,
  onError: (error: unknown) => void,
): NdiVideoTrack {
  let stopped = false;
  let writing = false;
  let pending: Picture | undefined;
  let inFlight: VideoFrame | undefined;
  let width = 1920;
  let height = 1080;
  let timestamp = -1;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    pending = undefined;
    track.removeEventListener('ended', ended);
    track.stop();
    inFlight?.close();
    inFlight = undefined;
    void writer.close().catch(() => undefined);
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    stop();
    onError(error);
  };
  const ended = () => fail(new Error('NDI video output ended unexpectedly.'));
  const publish = (picture: Picture) => {
    if (stopped) return;
    if (writing) { pending = picture; return; }
    let frame: VideoFrame;
    try {
      timestamp = Math.max(timestamp + 1, Math.round(performance.now() * 1000));
      if (picture.kind === 'black') {
        const data = new Uint8Array(picture.width * picture.height * 4);
        for (let i = 3; i < data.length; i += 4) data[i] = 255;
        frame = new VideoFrame(data, { format: 'BGRA', codedWidth: picture.width, codedHeight: picture.height, timestamp });
      } else {
        try {
          frame = new VideoFrame(picture.data, {
            format: 'BGRA', codedWidth: picture.width, codedHeight: picture.height,
            layout: [{ offset: 0, stride: picture.stride }], timestamp,
          });
        } catch {
          // A valid NDI layout can still be rejected by a particular WebCodecs runtime.
          frame = new VideoFrame(ndiVideoRgba(picture), {
            format: 'RGBA', codedWidth: picture.width, codedHeight: picture.height, timestamp,
          });
        }
      }
    } catch (error) { fail(error); return; }
    writing = true;
    inFlight = frame;
    let write: Promise<void>;
    try { write = writer.write(frame); }
    catch (error) { frame.close(); inFlight = undefined; writing = false; fail(error); return; }
    void write.then(() => {
      if (inFlight === frame) { frame.close(); inFlight = undefined; }
      writing = false;
      const next = pending;
      pending = undefined;
      if (next) publish(next);
    }, (error) => {
      if (inFlight === frame) { frame.close(); inFlight = undefined; }
      writing = false;
      fail(error);
    });
  };
  track.addEventListener('ended', ended);
  void writer.closed.then(ended, fail);
  return {
    stream, stop,
    push: (frame) => {
      if (stopped) return;
      validateNdiVideo(frame);
      width = frame.width; height = frame.height;
      publish(frame);
    },
    black: () => publish({ kind: 'black', width, height }),
  };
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
