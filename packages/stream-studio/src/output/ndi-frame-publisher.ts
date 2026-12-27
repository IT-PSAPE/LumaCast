import { isNdiVideoI422, ndiVideoLayout, ndiVideoRgba, validateNdiVideo, type NdiVideo } from './ndi-media';

// TypeScript's DOM types trail WebCodecs on these two.
type FrameInit = Omit<VideoFrameBufferInit, 'colorSpace'> & {
  colorSpace?: Omit<VideoColorSpaceInit, 'matrix'> & { matrix: VideoMatrixCoefficients | 'bt2020-ncl' };
  transfer?: ArrayBuffer[];
};
type Picture = NdiVideo | { kind: 'black'; width: number; height: number };

export interface NdiFramePublisher {
  push: (frame: NdiVideo) => void;
  /** An opaque black picture at the size of the last one. */
  black: () => void;
  stop: () => void;
}

/** Writes received pictures to a generated track as they are. Keeps only the newest one while the track is busy. */
export function createNdiFramePublisher(writer: WritableStreamDefaultWriter<VideoFrame>, onError: (error: unknown) => void): NdiFramePublisher {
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
    inFlight?.close();
    inFlight = undefined;
    void writer.close().catch(() => undefined);
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    stop();
    onError(error);
  };
  const publish = (picture: Picture) => {
    if (stopped) return;
    if (writing) { pending = picture; return; }
    let frame: VideoFrame;
    try {
      timestamp = Math.max(timestamp + 1, Math.round(performance.now() * 1000));
      frame = ndiVideoFrame(picture, timestamp);
    } catch (error) { fail(error); return; }
    writing = true;
    inFlight = frame;
    const settle = () => {
      if (inFlight === frame) { frame.close(); inFlight = undefined; }
      writing = false;
    };
    let write: Promise<void>;
    try { write = writer.write(frame); }
    catch (error) { settle(); fail(error); return; }
    void write.then(() => {
      settle();
      const next = pending;
      pending = undefined;
      if (next) publish(next);
    }, (error) => { settle(); fail(error); });
  };
  void writer.closed.then(() => fail(new Error('NDI video output ended unexpectedly.')), fail);
  return {
    stop,
    push: (frame) => {
      if (stopped) return;
      validateNdiVideo(frame);
      width = frame.width; height = frame.height;
      publish(frame);
    },
    black: () => publish({ kind: 'black', width, height }),
  };
}

export function ndiVideoFrame(picture: Picture, timestamp: number): VideoFrame {
  if (picture.kind === 'black') {
    const data = new Uint8Array(picture.width * picture.height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return new VideoFrame(data, { format: 'BGRA', codedWidth: picture.width, codedHeight: picture.height, timestamp });
  }
  const planar = isNdiVideoI422(picture);
  const size = { codedWidth: picture.width, codedHeight: picture.height, timestamp };
  const init: FrameInit = {
    ...size,
    format: planar ? 'I422' : 'BGRA',
    layout: ndiVideoLayout(picture),
    ...(planar && { colorSpace: ndiColorSpace(picture) }),
    // The received copy belongs to this picture alone, so the frame can take it over.
    transfer: [picture.data.buffer as ArrayBuffer],
  };
  try {
    return new VideoFrame(picture.data, init as VideoFrameBufferInit);
  } catch {
    // A valid NDI layout can still be rejected by a particular WebCodecs runtime.
    return new VideoFrame(ndiVideoRgba(picture), { ...size, format: 'RGBA' });
  }
}

/** NDI picks the matrix by size. The other two leave the colours as NDI's own conversion to BGRA does. */
function ndiColorSpace({ width, height }: NdiVideo): FrameInit['colorSpace'] {
  const matrix = width <= 720 && height <= 576 ? 'smpte170m' : width <= 1920 && height <= 1080 ? 'bt709' : 'bt2020-ncl';
  return { matrix, primaries: 'bt709', transfer: 'iec61966-2-1', fullRange: false };
}
