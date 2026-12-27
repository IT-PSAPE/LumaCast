import { drawStill, type Still } from '../../shared/stills';
import { inputCaptureConstraints, type InputDeviceOption } from './helpers';

type ProcessorConstructor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => { readable: ReadableStream<VideoFrame> };

/** Cameras open dark or washed out, and need a moment to set their exposure. */
const SETTLE_MS = 400;
/** Then a dark picture is taken for what the camera sees. */
const DARK_MS = 2000;
const DARK_LEVEL = 16;

/** One picture of what a camera shows. Reads a camera that is already running, and opens and closes any other. */
export async function takeCameraStill(device: InputDeviceOption, running: Iterable<MediaStream>, signal: AbortSignal): Promise<Still> {
  const inUse = [...running].flatMap((stream) => stream.getVideoTracks())
    .find((track) => track.readyState === 'live' && track.getSettings().deviceId === device.deviceId);
  if (inUse) return trackStill(inUse, signal, false);
  // What adding this camera asks for. An open camera offers only its current mode, so a smaller one could stay with the source.
  const stream = await navigator.mediaDevices.getUserMedia(inputCaptureConstraints('camera', device.deviceId || undefined));
  const close = () => stream.getTracks().forEach((track) => track.stop());
  // At once, because the caller may be about to open a camera itself.
  signal.addEventListener('abort', close, { once: true });
  try {
    const track = stream.getVideoTracks()[0];
    return track ? await trackStill(track, signal, true) : null;
  } finally { close(); }
}

async function trackStill(track: MediaStreamTrack, signal: AbortSignal, opening: boolean): Promise<Still> {
  const { MediaStreamTrackProcessor: Processor } = globalThis as typeof globalThis & { MediaStreamTrackProcessor?: ProcessorConstructor };
  if (!Processor || signal.aborted) return null;
  const reader = new Processor({ track, maxBufferSize: 1 }).readable.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  const openedAt = performance.now();
  try {
    for (;;) {
      const { value: frame, done } = await reader.read();
      if (done) return null;
      try {
        const age = performance.now() - openedAt;
        if (!opening || age >= DARK_MS || (age >= SETTLE_MS && !isDark(frame))) {
          return drawStill(frame, { width: frame.displayWidth, height: frame.displayHeight });
        }
      } finally { frame.close(); }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

function isDark(frame: VideoFrame): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 9;
  const drawing = canvas.getContext('2d', { willReadFrequently: true });
  if (!drawing) return false;
  drawing.drawImage(frame, 0, 0, 16, 9);
  const { data } = drawing.getImageData(0, 0, 16, 9);
  let light = 0;
  for (let i = 0; i < data.length; i += 4) light += Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
  return light / (data.length / 4) < DARK_LEVEL;
}
