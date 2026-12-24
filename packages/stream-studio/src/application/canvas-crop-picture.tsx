import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { SourceCrop } from '@lumacast/stream-model';
import type { SourceSize } from '../source/source-transform';

const MAX_SIDE = 1280;

export interface CanvasCropPictureProps {
  picture: HTMLImageElement | HTMLVideoElement;
  pictureSize: SourceSize;
  crop: SourceCrop;
  /** Places the whole picture over the canvas. */
  style: CSSProperties;
}

/** Shows, dimmed, the part of a picture that its crop hides. A video shows the frame it had when cropping began. */
export function CanvasCropPicture({ picture, pictureSize: { width, height }, crop, style }: CanvasCropPictureProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvasWidth = Math.max(1, Math.round(width * scale));
  const canvasHeight = Math.max(1, Math.round(height * scale));
  useLayoutEffect(() => {
    const context = canvasRef.current?.getContext('2d');
    context?.clearRect(0, 0, canvasWidth, canvasHeight);
    context?.drawImage(picture, 0, 0, canvasWidth, canvasHeight);
  }, [picture, canvasWidth, canvasHeight]);
  const left = `${crop.left / width * 100}%`;
  const right = `${100 - crop.right / width * 100}%`;
  const top = `${crop.top / height * 100}%`;
  const bottom = `${100 - crop.bottom / height * 100}%`;
  return <canvas ref={canvasRef} width={canvasWidth} height={canvasHeight} className="canvas-crop-picture" aria-hidden="true" style={{
    ...style,
    clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left} ${top}, ${right} ${top}, ${right} ${bottom}, ${left} ${bottom}, ${left} ${top})`,
  }} />;
}
