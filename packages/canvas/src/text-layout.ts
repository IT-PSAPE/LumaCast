export { measureTextLineLayoutHeight } from '@lumacast/composition';

type TextVerticalAlign = 'top' | 'middle' | 'bottom';

export function measureTextLineStackHeight(lineCount: number, fontSize: number, lineHeight: number): number {
  return fontSize + Math.max(0, lineCount - 1) * fontSize * lineHeight;
}

export function textLineBleedPadding(fontSize: number, lineHeight: number): number {
  return Math.max(0, (fontSize - fontSize * lineHeight) / 2);
}

export function textOverflowOffset(verticalAlign: TextVerticalAlign, containerHeight: number, textHeight: number): number {
  if (verticalAlign === 'bottom') return Math.min(0, containerHeight - textHeight);
  if (verticalAlign === 'middle') return Math.min(0, (containerHeight - textHeight) / 2);
  return 0;
}
