import type { CSSProperties } from 'react';
import type { SlideElement, TextElementPayload, RichBody, RichBoxStyle } from '@lumacast/composition';
import { synthesizePlain } from '@lumacast/composition';
import { SELECTION_ACCENT_HIGHLIGHT } from '@lumacast/canvas';

// ── How the editor is laid out ───────────────────────────────
//
// While an element is being edited the canvas stops drawing its text
// (scene-node-text.tsx `hideText`) and this contentEditable renders it
// instead, visibly, with the element's own font, size, color, decorations,
// case, stroke, and shadow. Text, caret, and selection therefore come from
// ONE layout engine (the browser's) and always agree with each other. Nothing
// is measured or cached to position them.
//
// The geometry is declarative: a frame div sits exactly on the element bounds
// (the same box the transformer shows) and is a column flexbox whose
// `justify-content` is the element's vertical alignment. That single rule
// reproduces both of the canvas's vertical placements — content shorter than
// the box is centred/bottom-aligned inside it, and content taller than the
// box overflows equally above and below (middle), upward (bottom), or
// downward (top) — which is exactly what the canvas draws once the edit is
// committed, so nothing shifts on enter or exit.

export const SELECTION_HIGHLIGHT = 'rt-editor-selection';

/**
 * The editor's static rules (`.rt-editor` marker columns and selection paint)
 * live in theme.css so the page CSP needs no inline `<style>` element. Only the
 * shared selection colour is injected, through the CSSOM (not blocked by CSP),
 * so it stays defined once in `@lumacast/canvas`.
 */
export function ensureEditorStyle(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--rt-selection-color', SELECTION_ACCENT_HIGHLIGHT);
}

export function initialBodyFor(payload: TextElementPayload | null): RichBody {
  if (!payload) return [{ runs: [{ text: '' }], indent: 0 }];
  return payload.format === 'rich' && payload.richBody && payload.richBody.length > 0
    ? payload.richBody
    : synthesizePlain(payload);
}

// Largest size any run resolves to, in em of the box size. Only used for the
// line-height < 1 bleed below, where the canvas nudges top/bottom-aligned text
// outward by half the glyph overshoot so it stays inside the element bounds.
export function bodyMaxFontSizeEm(body: RichBody, box: RichBoxStyle): number {
  let max = 1;
  if (!box.fontSize || !Number.isFinite(box.fontSize)) return max;
  for (const block of body) {
    for (const run of block.runs) {
      if (run.fontSize !== undefined && Number.isFinite(run.fontSize)) max = Math.max(max, run.fontSize / box.fontSize);
    }
  }
  return max;
}

export function textStrokeStyle(payload: TextElementPayload, scale: number): CSSProperties {
  const width = payload.textStrokeWidth ?? 0;
  if (!payload.textStrokeEnabled || width <= 0) return {};
  const color = payload.textStrokeColor ?? '#111111';
  const position = payload.textStrokePosition ?? 'outside';
  // The canvas draws an outside stroke at twice the width underneath the fill;
  // paint-order reproduces that. Center and inside strokes both draw over the
  // fill at the authored width (CSS cannot clip a stroke to the glyph interior;
  // an inside stroke therefore reads a hair thinner while editing).
  return position === 'outside'
    ? { WebkitTextStroke: `${width * 2 * scale}px ${color}`, paintOrder: 'stroke fill' }
    : { WebkitTextStroke: `${width * scale}px ${color}` };
}

export function textShadowStyle(payload: TextElementPayload, scale: number): CSSProperties {
  if (!payload.textShadowEnabled) return {};
  const x = (payload.textShadowOffsetX ?? 0) * scale;
  const y = (payload.textShadowOffsetY ?? 0) * scale;
  const blur = (payload.textShadowBlur ?? 0) * scale;
  return { textShadow: `${x}px ${y}px ${blur}px ${payload.textShadowColor ?? '#000000'}` };
}

// Same transform order as the Konva Group (scene-node.tsx / sceneNodeFrame):
// offset for a flip, then scale, then rotate, all about the element origin.
export function frameTransform(element: SlideElement, payload: TextElementPayload, width: number, height: number): string | undefined {
  const parts: string[] = [];
  if (element.rotation) parts.push(`rotate(${element.rotation}deg)`);
  const flipX = payload.flipX ? -1 : 1;
  const flipY = payload.flipY ? -1 : 1;
  if (flipX < 0 || flipY < 0) {
    parts.push(`scale(${flipX}, ${flipY})`);
    parts.push(`translate(${flipX < 0 ? -width : 0}px, ${flipY < 0 ? -height : 0}px)`);
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export const JUSTIFY_FOR_VERTICAL_ALIGN = { top: 'flex-start', middle: 'center', bottom: 'flex-end' } as const;

export function highlightRegistry(): HighlightRegistry | null {
  if (typeof CSS === 'undefined' || typeof Highlight === 'undefined') return null;
  return CSS.highlights ?? null;
}
