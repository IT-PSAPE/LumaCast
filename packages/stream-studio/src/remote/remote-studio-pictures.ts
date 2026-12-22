import { useEffect, useRef, type RefObject } from 'react';
import type { RemoteStudioView } from '@lumacast/stream-model';

export interface RemoteStudioFrame {
  view: RemoteStudioView;
  /** JPEG bytes. */
  data: Uint8Array;
}

export const REMOTE_PICTURE = { width: 960, height: 540, intervalMs: 250 } as const;
/** The most one picture may weigh; a busier one is tried again at the lower quality. */
const MAX_BYTES = 512 * 1024;
const QUALITIES = [0.7, 0.4] as const;

/** The size of `source` fitted inside the picture box, never enlarged. */
function fitted(source: HTMLCanvasElement): { width: number; height: number } {
  const scale = Math.min(1, REMOTE_PICTURE.width / source.width, REMOTE_PICTURE.height / source.height);
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
}

async function encode(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  for (const quality of QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size > 0 && blob.size <= MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
  }
  return null;
}

/**
 * Small pictures of the monitors for other machines, on a timer of their own. Reading the canvas now and then keeps
 * Program on its resting clock; a frame subscription would hold it at the full output rate.
 */
export function useRemotePictures({ watched, programCanvasRef, previewCanvasRef, onFrame }: {
  watched: boolean;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  /** Empty while there is no separate Preview. */
  previewCanvasRef: RefObject<HTMLCanvasElement | null>;
  onFrame: (frame: RemoteStudioFrame) => void;
}): void {
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  useEffect(() => {
    if (!watched) return;
    let stopped = false;
    const samplers = ([['program', programCanvasRef], ['preview', previewCanvasRef]] as const).map(([view, sourceRef]) => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { alpha: false });
      let encoding = false;
      return async () => {
        const source = sourceRef.current;
        if (encoding || !context || !source?.width || !source.height) return;
        encoding = true;
        try {
          const { width, height } = fitted(source);
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          context.drawImage(source, 0, 0, width, height);
          const data = await encode(canvas);
          if (data && !stopped) onFrameRef.current({ view, data });
        } catch { /* A missed picture is replaced by the next one. */ } finally { encoding = false; }
      };
    });
    const sample = () => { for (const take of samplers) void take(); };
    sample();
    const timer = setInterval(sample, REMOTE_PICTURE.intervalMs);
    return () => { stopped = true; clearInterval(timer); };
  }, [watched, programCanvasRef, previewCanvasRef]);
}
