import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { ViewFrame } from '../../shared/desktop-api';

/** Draws a frame. With `clipping`, lost shadows turn blue and lost highlights red. `tint` draws a mask's strength in red. */
export function Picture({
  frame,
  mode = 'plain',
  style,
  className,
}: {
  frame: ViewFrame;
  mode?: 'plain' | 'clipping' | 'tint';
  style?: CSSProperties;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    if (element.width !== frame.width) element.width = frame.width;
    if (element.height !== frame.height) element.height = frame.height;
    const data = mode === 'plain' ? frame.data : (mode === 'clipping' ? clipped : tinted)(frame.data);
    element.getContext('2d')?.putImageData(new ImageData(data, frame.width, frame.height), 0, 0);
  }, [frame, mode]);
  return <canvas ref={canvas} aria-hidden="true" className={className} style={style} />;
}

function clipped(source: Uint8ClampedArray<ArrayBuffer>) {
  const data = new Uint8ClampedArray(source);
  for (let i = 0; i < data.length; i += 4) {
    const red = data[i]!;
    const green = data[i + 1]!;
    const blue = data[i + 2]!;
    if (red === 255 || green === 255 || blue === 255) {
      data[i] = 255;
      data[i + 1] = 40;
      data[i + 2] = 50;
    } else if (red === 0 && green === 0 && blue === 0) {
      data[i] = 0;
      data[i + 1] = 110;
      data[i + 2] = 255;
    }
  }
  return data;
}

function tinted(source: Uint8ClampedArray<ArrayBuffer>) {
  const data = new Uint8ClampedArray(source);
  for (let i = 0; i < data.length; i += 4) {
    data[i + 3] = data[i]! * 0.55;
    data[i] = 248;
    data[i + 1] = 51;
    data[i + 2] = 65;
  }
  return data;
}
