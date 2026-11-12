import { useMemo } from 'react';
import type { RichBody, RichBoxStyle, SlideElement, TextElementPayload } from '@lumacast/composition';
import { computeAutoFitRichTextFontSize } from '@lumacast/composition';
import { useFontAvailabilityEpoch } from '@lumacast/canvas';
import { bodyMaxFontSizeEm } from './inline-text-style';

interface UseInlineTextMetricsOptions {
  element: SlideElement | undefined;
  payload: TextElementPayload | null;
  body: RichBody;
  box: RichBoxStyle;
  lineHeight: number;
}

// Null-safe because every hook must run on every render: `element`/`payload`
// can be absent on the render where the editing target has just disappeared.
//
// `baseFontSize` is in UNSCALED element units (matching scene-node-text.tsx's
// own `fontSize`). With auto-fit it is the size the canvas will draw the
// committed text at, recomputed from the live body on every change.
export function useInlineTextMetrics({ element, payload, body, box, lineHeight }: UseInlineTextMetricsOptions) {
  const fontEpoch = useFontAvailabilityEpoch();
  const hasText = Boolean(element && payload);
  const autoFit = payload?.autoFit ?? false;
  const payloadFontSize = payload?.fontSize ?? 0;
  const autoFitMaxFontSize = payload?.autoFitMaxFontSize ?? payloadFontSize;
  const elementWidth = element?.width ?? 0;
  const elementHeight = element?.height ?? 0;
  const baseFontSize = useMemo(() => {
    // Referencing `fontEpoch` keeps it a real dependency: it re-measures once system fonts finish loading.
    void fontEpoch;
    if (!hasText) return 0;
    return autoFit
      ? computeAutoFitRichTextFontSize({
          body,
          box,
          width: elementWidth,
          height: elementHeight,
          lineHeight,
          maxFontSize: autoFitMaxFontSize,
        })
      : payloadFontSize;
  }, [hasText, autoFit, autoFitMaxFontSize, payloadFontSize, lineHeight, body, box, elementWidth, elementHeight, fontEpoch]);
  const maxFontSizeEm = useMemo(() => bodyMaxFontSizeEm(body, box), [body, box]);
  return { baseFontSize, maxFontSizeEm };
}
