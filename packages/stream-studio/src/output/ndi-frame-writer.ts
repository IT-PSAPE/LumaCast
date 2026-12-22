import type { NdiSendPortMessage, NdiSendPortReply } from '@lumacast/stream-model';
import type { VideoSize } from '../canvas/output-scaling';
import { drawNdiProgramFrame } from './ndi-media';

export type NdiFrameResult = { type: 'sent' } | { type: 'error'; message: string };

/** Read Program pictures back and pass them to the NDI process. Runs in the output worker, or inline without one. */
export function createNdiFrameWriter(
  port: MessagePort, canvas: HTMLCanvasElement | OffscreenCanvas, size: VideoSize,
  onResult: (result: NdiFrameResult) => void,
): (program: HTMLCanvasElement | VideoFrame) => void {
  Object.assign(canvas, { width: size.width, height: size.height });
  const drawing = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null;
  if (!drawing) throw new Error('Program video cannot be read for NDI.');
  port.onmessage = ({ data }: MessageEvent<NdiSendPortReply>) => {
    onResult(data.type === 'error' ? { type: 'error', message: data.message } : { type: 'sent' });
  };
  port.addEventListener('close', () => onResult({ type: 'error', message: 'The NDI utility process stopped.' }));
  return (program) => {
    if (!drawNdiProgramFrame(drawing, program, size)) { onResult({ type: 'sent' }); return; }
    const { data } = drawing.getImageData(0, 0, size.width, size.height);
    // Electron drops messages that transfer an ArrayBuffer to its own ports, so this one is copied.
    port.postMessage({
      type: 'video', frame: { ...size, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) },
    } satisfies NdiSendPortMessage);
  };
}
