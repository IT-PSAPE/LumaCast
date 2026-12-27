import type { NdiProgramFrame, NdiSendPortMessage, NdiSendPortReply } from '@lumacast/stream-model';
import type { VideoSize } from '../canvas/output-scaling';
import { drawNdiProgramFrame } from './ndi-media';

export type NdiFrameResult = { type: 'sent' } | Exclude<NdiSendPortReply, { type: 'video-sent' }>;

/** The byte order of a picture that can be copied as it is, without drawing it first. */
function plainFormat(program: HTMLCanvasElement | VideoFrame, size: VideoSize): NdiProgramFrame['format'] | null {
  if (!('visibleRect' in program) || program.visibleRect?.width !== size.width || program.visibleRect.height !== size.height) return null;
  if (program.format === 'RGBA' || program.format === 'RGBX') return 'RGBA';
  return program.format === 'BGRA' || program.format === 'BGRX' ? 'BGRA' : null;
}

/** Read Program pictures back and pass them to the NDI process. Runs in the output worker, or inline without one. */
export function createNdiFrameWriter(
  port: MessagePort, canvas: HTMLCanvasElement | OffscreenCanvas, size: VideoSize,
  onResult: (result: NdiFrameResult) => void,
): (program: HTMLCanvasElement | VideoFrame) => Promise<void> {
  Object.assign(canvas, { width: size.width, height: size.height });
  const drawing = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null;
  if (!drawing) throw new Error('Program video cannot be read for NDI.');
  port.onmessage = ({ data }: MessageEvent<NdiSendPortReply>) => { onResult(data.type === 'video-sent' ? { type: 'sent' } : data); };
  port.addEventListener('close', () => onResult({ type: 'error', message: 'The NDI utility process stopped.' }));
  // Electron drops messages that transfer an ArrayBuffer to its own ports, so this one is copied.
  const post = (format: NdiProgramFrame['format'], data: Uint8Array) =>
    port.postMessage({ type: 'video', frame: { ...size, format, data } } satisfies NdiSendPortMessage);
  const spare: Uint8Array<ArrayBuffer>[] = [];
  let copies = true;
  let posted: Promise<unknown> = Promise.resolve();

  /** Copies overlap, so one slow readback does not hold up the next. They are still sent in order. */
  const copy = (frame: VideoFrame, format: NdiProgramFrame['format']) => {
    const data = spare.pop() ?? new Uint8Array(size.width * size.height * 4);
    const read = frame.copyTo(data, { layout: [{ offset: 0, stride: size.width * 4 }] });
    const sent = Promise.all([read, posted]).then(() => { post(format, data); spare.push(data); });
    posted = sent.catch(() => undefined);
    return sent;
  };
  const draw = (program: HTMLCanvasElement | VideoFrame) => {
    if (!drawNdiProgramFrame(drawing, program, size)) { onResult({ type: 'sent' }); return; }
    const { data } = drawing.getImageData(0, 0, size.width, size.height);
    post('RGBA', new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  };
  return async (program) => {
    const format = copies ? plainFormat(program, size) : null;
    if (format) {
      try { await copy(program as VideoFrame, format); return; }
      // Some graphics drivers cannot copy a picture they can still draw.
      catch { copies = false; }
    }
    draw(program);
  };
}
