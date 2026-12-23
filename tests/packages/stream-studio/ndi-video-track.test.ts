import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNdiVideoTrack } from '../../../packages/stream-studio/src/output/ndi-video-track';
import { ndiVideoRgba } from '../../../packages/stream-studio/src/output/ndi-media';
import type { NdiFrame } from '../../../packages/stream-model/src/ndi';

type Video = Extract<NdiFrame, { kind: 'video' }>;
const picture = (value: number): Video => ({
  kind: 'video', width: 1, height: 2, stride: 8, frameRateN: 120, frameRateD: 1,
  data: Uint8Array.of(value, 2, 3, 255, 91, 92, 93, 94, 5, 6, 7, 128, 95, 96, 97, 98),
});

function installGenerator(rejectedStride?: number) {
  const frames: FakeFrame[] = [];
  const writes: { frame: FakeFrame; resolve: () => void; reject: (error: Error) => void }[] = [];
  const tracks: FakeTrack[] = [];
  let closeWriter!: () => void;
  class FakeFrame {
    readonly close = vi.fn();
    constructor(readonly data: Uint8Array, readonly init: VideoFrameBufferInit) {
      if (init.format === 'BGRA' && init.layout?.[0]?.stride === rejectedStride && rejectedStride !== undefined) {
        throw new Error('Unsupported layout');
      }
      frames.push(this);
    }
  }
  const writer = {
    closed: new Promise<void>((resolve) => { closeWriter = resolve; }),
    close: vi.fn(async () => undefined),
    write: vi.fn((frame: FakeFrame) => new Promise<void>((resolve, reject) => writes.push({ frame, resolve, reject }))),
  };
  class FakeTrack extends EventTarget {
    readonly stop = vi.fn();
    readonly writable = { getWriter: () => writer };
    constructor() { super(); tracks.push(this); }
  }
  class FakeStream {
    constructor(readonly tracks: FakeTrack[]) {}
    getVideoTracks() { return this.tracks; }
  }
  vi.stubGlobal('VideoFrame', FakeFrame);
  vi.stubGlobal('MediaStreamTrackGenerator', FakeTrack);
  vi.stubGlobal('MediaStream', FakeStream);
  return { frames, writes, writer, closeWriter, getTrack: () => tracks[0]! };
}

afterEach(() => vi.unstubAllGlobals());

describe('NDI video track', () => {
  it('passes padded BGRA through and replaces stale pending frames', async () => {
    const { frames, writes, getTrack } = installGenerator();
    const fail = vi.fn();
    const output = createNdiVideoTrack(fail);
    const first = picture(1);
    output.push(first);
    output.push(picture(2));
    const newest = picture(3);
    output.push(newest);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.frame.data).toBe(first.data);
    expect(writes[0]!.frame.init).toMatchObject({
      format: 'BGRA', codedWidth: 1, codedHeight: 2, layout: [{ offset: 0, stride: 8 }], transfer: [first.data.buffer],
    });
    writes[0]!.resolve();
    await Promise.resolve();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.frame.data).toBe(newest.data);
    expect(frames[0]!.close).toHaveBeenCalledOnce();
    expect(frames[1]!.close).toHaveBeenCalledOnce();
    output.stop();
    writes[1]!.resolve();
    await Promise.resolve();
    expect(frames[2]!.close).toHaveBeenCalledOnce();
    expect(getTrack().stop).toHaveBeenCalledOnce();
    expect(fail).not.toHaveBeenCalled();
  });

  it.each([[720, 576, 'smpte170m'], [1920, 1080, 'bt709'], [3840, 2160, 'bt2020-ncl']])(
    'passes a %i x %i 4:2:2 picture through with the matrix NDI uses at that size', (width, height, matrix) => {
      const { writes } = installGenerator();
      const output = createNdiVideoTrack(vi.fn());
      const data = new Uint8Array(width * height * 2);
      output.push({ kind: 'video', format: 'I422', width, height, stride: width, frameRateN: 60, frameRateD: 1, data });
      expect(writes[0]!.frame.data).toBe(data);
      expect(writes[0]!.frame.init).toMatchObject({
        format: 'I422', codedWidth: width, codedHeight: height, transfer: [data.buffer],
        colorSpace: { matrix, primaries: 'bt709', transfer: 'iec61966-2-1', fullRange: false },
        layout: [{ offset: 0, stride: width }, { offset: width * height, stride: width / 2 }, { offset: width * height * 1.5, stride: width / 2 }],
      });
      output.stop();
    });

  it('converts 4:2:2 for a canvas and refuses a short picture', () => {
    const colours = (width: number, height: number, [y, u, v]: number[]) => ndiVideoRgba({
      kind: 'video', format: 'I422', width, height, stride: width, frameRateN: 60, frameRateD: 1,
      data: Uint8Array.from({ length: width * height * 2 }, (_, index) => index < width * height ? y! : index < width * height * 1.5 ? u! : v!),
    }).slice(0, 4);
    const near = (actual: Uint8ClampedArray, expected: number[]) => expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(2));
    near(colours(2, 2, [235, 128, 128]), [255, 255, 255, 255]);
    near(colours(2, 2, [81, 90, 240]), [255, 0, 0, 255]);
    near(colours(1280, 720, [63, 102, 240]), [255, 0, 0, 255]);
    expect(() => ndiVideoRgba({ kind: 'video', format: 'I422', width: 2, height: 2, stride: 2, frameRateN: 60, frameRateD: 1, data: new Uint8Array(7) }))
      .toThrow('Invalid NDI video');
  });

  it('queues opaque black at the most recent dimensions on signal loss', async () => {
    const { writes } = installGenerator();
    const output = createNdiVideoTrack(vi.fn());
    output.push(picture(1));
    output.push(picture(2));
    output.black();
    writes[0]!.resolve();
    await Promise.resolve();
    const black = writes[1]!.frame;
    expect(black.init).toMatchObject({ format: 'BGRA', codedWidth: 1, codedHeight: 2 });
    expect([...black.data]).toEqual([0, 0, 0, 255, 0, 0, 0, 255]);
    output.stop();
  });

  it('rejects invalid input before writing and reports writer failures once', async () => {
    const { writes, getTrack } = installGenerator();
    const fail = vi.fn();
    const output = createNdiVideoTrack(fail);
    expect(() => output.push({ ...picture(1), stride: 3 })).toThrow('Invalid NDI video');
    expect(writes).toHaveLength(0);
    output.push(picture(1));
    output.push(picture(2));
    const error = new Error('writer closed');
    writes[0]!.reject(error);
    await Promise.resolve();
    expect(fail).toHaveBeenCalledExactlyOnceWith(error);
    expect(getTrack().stop).toHaveBeenCalledOnce();
    output.push(picture(3));
    expect(writes).toHaveLength(1);
  });

  it('converts a rejected BGRA layout to RGBA without losing padded rows', () => {
    const { writes } = installGenerator(8);
    const output = createNdiVideoTrack(vi.fn());
    output.push(picture(1));
    expect(writes[0]!.frame.init).toMatchObject({ format: 'RGBA', codedWidth: 1, codedHeight: 2 });
    expect([...writes[0]!.frame.data]).toEqual([3, 2, 1, 255, 7, 6, 5, 128]);
    output.stop();
  });

  it.each(['track', 'writer'] as const)('reports an unexpected %s end once', async (ending) => {
    const { getTrack, closeWriter } = installGenerator();
    const fail = vi.fn();
    const output = createNdiVideoTrack(fail);
    if (ending === 'track') getTrack().dispatchEvent(new Event('ended'));
    else { closeWriter(); await Promise.resolve(); }
    expect(fail).toHaveBeenCalledOnce();
    expect(getTrack().stop).toHaveBeenCalledOnce();
    output.stop();
    getTrack().dispatchEvent(new Event('ended'));
    expect(fail).toHaveBeenCalledOnce();
  });

  it('uses the canvas path when BGRA or generators are unavailable', () => {
    installGenerator();
    vi.stubGlobal('VideoFrame', class { constructor() { throw new Error('BGRA unsupported'); } });
    const requestFrame = vi.fn();
    const track = { requestFrame, stop: vi.fn() };
    const drawing = { putImageData: vi.fn(), fillRect: vi.fn(), fillStyle: '' };
    const canvas = {
      width: 0, height: 0, getContext: () => drawing,
      captureStream: () => ({ getVideoTracks: () => [track] }),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('ImageData', class {
      constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
    });
    const output = createNdiVideoTrack(vi.fn());
    output.push(picture(1));
    expect([canvas.width, canvas.height]).toEqual([1, 2]);
    expect(drawing.putImageData).toHaveBeenCalledOnce();
    const image = drawing.putImageData.mock.calls[0]![0] as { data: Uint8ClampedArray };
    expect([...image.data]).toEqual([3, 2, 1, 255, 7, 6, 5, 128]);
    output.black();
    expect(drawing.fillRect).toHaveBeenCalledWith(0, 0, 1, 2);
    expect(requestFrame).toHaveBeenCalledTimes(2);
    output.stop();
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
