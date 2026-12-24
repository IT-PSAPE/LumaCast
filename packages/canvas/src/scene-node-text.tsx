import { useCallback, useMemo, useRef } from 'react';
import { Rect, Shape } from 'react-konva';
import type { Context } from 'konva/lib/Context';
import type { Shape as KonvaShape } from 'konva/lib/Shape';
import type { TextCaseTransform, TextElementPayload, TextHorizontalAlign } from '@lumacast/composition';
import {
  type PreparedRichLayout,
  type RichBody,
  type RichBoxStyle,
  alignRichLayout,
  boxStyleFromPayload,
  buildBoxWithAutoFit,
  computeAutoFitRichTextFontSize,
  createCanvasMeasurer,
  prepareRichLayout,
  stringToGraphemes,
  textToRichBody,
  type RenderNode,
} from '@lumacast/composition';
import { textLineBleedPadding, textOverflowOffset } from './text-layout';
import { useResolvedText } from './use-resolved-text';
import { useFontAvailabilityEpoch } from './use-font-availability-epoch';

function transformTextCase(text: string, mode: TextCaseTransform): string {
  if (mode === 'uppercase') return text.toUpperCase();
  if (mode === 'sentence') return text.replace(/(^\s*\w|[.!?]\s+\w)/g, (match) => match.toUpperCase());
  return text;
}

function textAlign(alignment: TextHorizontalAlign): 'left' | 'center' | 'right' | 'justify' {
  if (alignment === 'center') return 'center';
  if (alignment === 'right' || alignment === 'end') return 'right';
  if (alignment === 'justify') return 'justify';
  return 'left';
}

function applyCaseToBody(body: RichBody, mode: TextCaseTransform): RichBody {
  if (mode === 'none') return body;
  return body.map((block) => ({
    ...block,
    runs: block.runs.map((run) => ({ ...run, text: transformTextCase(run.text, mode) })),
  }));
}

// ── Run-aware text draw (replaces the Konva <Text> render path) ──────────────
//
// Draws a laid-out RichBody directly into the scene context, mirroring Konva
// Text's own `_sceneFunc` so plain text stays pixel-identical: alphabetic
// baseline with translateY = (ascent - descent)/2 + lineHeightPx/2, vertical
// align over the frame height, per-line horizontal align (incl. justify), and
// underline/line-through drawn at Konva's offsets. All text — plain, bound, and
// rich — flows through here so there is exactly one Konva node per element.

const sharedMeasurer = createCanvasMeasurer();

interface RichStrokeSpec {
  color: string;
  width: number;
  fillAfter: boolean; // outside stroke draws stroke-then-fill; center draws fill-then-stroke
}

interface RichPaintParams {
  fill: boolean;
  stroke?: RichStrokeSpec;
  letterSpacing?: number;
}

function buildBoxWithFontSize(box: RichBoxStyle, fontSize: number): RichBoxStyle {
  return { ...box, fontSize };
}

function drawRichBody(ctx: CanvasRenderingContext2D, layout: PreparedRichLayout & { alignY: number }, paintParams: RichPaintParams): void {
  const { width, align, alignY, lines } = layout;
  const { fill, stroke, letterSpacing = 0 } = paintParams;
  const totalLines = lines.length;

  ctx.textBaseline = 'alphabetic';

  const applyStrokeStyle = (): void => {
    if (!stroke) return;
    ctx.lineWidth = stroke.width;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;
  };

  const paint = (text: string, x: number, baselineY: number, color: string): void => {
    if (stroke && stroke.fillAfter) {
      applyStrokeStyle();
      ctx.strokeText(text, x, baselineY);
    }
    if (fill) {
      ctx.fillStyle = color;
      ctx.fillText(text, x, baselineY);
    }
    if (stroke && !stroke.fillAfter) {
      applyStrokeStyle();
      ctx.strokeText(text, x, baselineY);
    }
  };

  const decorate = (from: number, to: number, y: number, color: string, thickness: number): void => {
    if (!fill) return;
    ctx.save();
    ctx.beginPath();
    ctx.lineWidth = thickness;
    ctx.strokeStyle = color;
    ctx.moveTo(from, y);
    ctx.lineTo(from + Math.round(to - from), y);
    ctx.stroke();
    ctx.restore();
  };

  // Konva's own Text shape switches to a per-character draw loop whenever
  // letterSpacing is nonzero (see node_modules/konva Text.js `_sceneFunc`),
  // advancing by each glyph's own width plus the gap — a single fillText call
  // cannot space glyphs apart, only shift where the whole string starts.
  const paintLetterSpaced = (text: string, x: number, baselineY: number, color: string, font: string): number => {
    let cursor = x;
    for (const grapheme of stringToGraphemes(text)) {
      paint(grapheme, cursor, baselineY, color);
      cursor += sharedMeasurer(grapheme, font) + letterSpacing;
    }
    return cursor;
  };

  let yOffset = 0;
  for (let lineIndex = 0; lineIndex < totalLines; lineIndex += 1) {
    const line = lines[lineIndex];
    const baselineY = alignY + yOffset + line.translateY;
    const isJustify = align === 'justify' && !line.lastInParagraph;
    const extraPerSpace = isJustify && line.spaceCount > 0 ? (width - line.indentX - line.width) / line.spaceCount : 0;
    const startX = isJustify ? line.indentX : line.startX;

    if (line.marker) {
      if (line.markerFont) ctx.font = line.markerFont;
      paint(line.marker, isJustify ? 0 : line.groupX, baselineY, line.markerColor ?? '#000000');
    }

    let x = startX;
    for (const piece of line.pieces) {
      ctx.font = piece.font;
      const pieceStartX = x;
      if (!isJustify) {
        if (letterSpacing !== 0) {
          x = paintLetterSpaced(piece.text, x, baselineY, piece.color, piece.font);
        } else {
          paint(piece.text, x, baselineY, piece.color);
          x += piece.width;
        }
      } else {
        for (const segment of piece.segments) {
          if (letterSpacing !== 0) {
            x = paintLetterSpaced(segment.text, x, baselineY, piece.color, piece.font);
          } else {
            paint(segment.text, x, baselineY, piece.color);
            x += segment.width;
          }
          x += segment.isSpace ? extraPerSpace : 0;
        }
      }
      const thickness = piece.fontSize / 15;
      const offset = Math.round(piece.fontSize / 4);
      if (piece.underline) decorate(pieceStartX, x, baselineY + offset, piece.color, thickness);
      if (piece.strike) decorate(pieceStartX, x, baselineY - offset, piece.color, thickness);
    }
    yOffset += line.lineHeightPx;
  }
}

// ── Component ────────────────────────────────────────────────

interface SceneNodeTextProps {
  node: RenderNode;
  /** While the inline editor shows this element's text in the DOM, the canvas draws only the background. */
  hideText?: boolean;
}

export function SceneNodeText({ node, hideText = false }: SceneNodeTextProps) {
  const element = node.element;
  const payload = element.payload as TextElementPayload;
  const fontEpoch = useFontAvailabilityEpoch();

  const { text: resolvedText, fill: bindingFill } = useResolvedText({ text: payload.text, binding: payload.binding }, node.bindingOverride);
  const caseMode = payload.caseTransform ?? 'none';
  const lineHeight = payload.lineHeight ?? 1.25;
  const verticalAlign = payload.verticalAlign ?? 'middle';
  const hasBinding = Boolean(payload.binding);
  const fontFamily = payload.fontFamily || 'sans-serif';
  // A linked timer text-colours itself while a threshold is active; every
  // other binding (and an idle/thresholdless timer) keeps the element's own
  // authored fill.
  const timerThresholdFill = payload.binding?.kind === 'timer' ? bindingFill : null;
  // The box style derives only from the formatting fields passed explicitly
  // below (and listed in the deps); the rest of the payload is read through a
  // ref so unrelated payload edits (text, geometry, ...) don't mint a new box
  // and invalidate the layout memos.
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const baseBox = useMemo<RichBoxStyle>(() => {
    const resolved = boxStyleFromPayload({
      ...payloadRef.current,
      color: payload.color,
      fontSize: payload.fontSize,
      italic: payload.italic,
      strikethrough: payload.strikethrough,
      underline: payload.underline,
      weight: payload.weight,
      letterSpacing: payload.letterSpacing,
    });
    resolved.fontFamily = fontFamily;
    if (timerThresholdFill) resolved.color = timerThresholdFill;
    return resolved;
  }, [payload.color, payload.fontSize, payload.italic, payload.strikethrough, payload.underline, payload.weight, payload.letterSpacing, fontFamily, timerThresholdFill]);

  const body = useMemo<RichBody>(() => {
    const base = hasBinding
      ? textToRichBody(resolvedText)
      : payload.format === 'rich' && payload.richBody && payload.richBody.length > 0
        ? payload.richBody
        : textToRichBody(resolvedText);
    return applyCaseToBody(base, caseMode);
  }, [caseMode, hasBinding, payload.format, payload.richBody, resolvedText]);

  const autoFitEnabled = payload.autoFit ?? false;
  const autoFitMaxFontSize = payload.autoFitMaxFontSize ?? payload.fontSize;
  const fontSize = useMemo(
    () => {
      // Measurement reads global font state: `fontEpoch` re-fits once web fonts finish loading.
      void fontEpoch;
      return autoFitEnabled
        ? computeAutoFitRichTextFontSize({
            body,
            box: baseBox,
            width: element.width,
            height: element.height,
            lineHeight,
            maxFontSize: autoFitMaxFontSize,
          })
        : payload.fontSize;
    },
    [autoFitEnabled, autoFitMaxFontSize, body, baseBox, element.width, element.height, lineHeight, payload.fontSize, fontEpoch],
  );

  const box = useMemo<RichBoxStyle>(() => {
    if (autoFitEnabled) return buildBoxWithAutoFit(baseBox, fontSize, baseBox.fontSize);
    return buildBoxWithFontSize(baseBox, fontSize);
  }, [autoFitEnabled, baseBox, fontSize]);
  // The effective letter spacing (already auto-fit-scaled via `box`) — draw
  // must use this, not the raw payload value, so glyph gaps match the
  // wrap/alignment measurements computed against the same `box`.
  const letterSpacing = box.letterSpacing ?? 0;

  const align = textAlign(payload.alignment ?? 'left');
  const preparedRichContent = useMemo(
    () => {
      // Measurement reads global font state: `fontEpoch` re-measures once web fonts finish loading.
      void fontEpoch;
      return prepareRichLayout({ body, box, width: element.width, lineHeight, align });
    },
    [body, box, element.width, lineHeight, align, fontEpoch],
  );
  const textBleedPadding = textLineBleedPadding(preparedRichContent.maxFontSize, lineHeight);
  // autoFit shrinks the font to fit within element.height; lock the frame to
  // the element bounds so measurement overshoot at wrap boundaries doesn't
  // briefly expand and snap back while typing.
  const textFrameContentHeight = autoFitEnabled
    ? element.height
    : Math.max(element.height, preparedRichContent.contentHeight, preparedRichContent.layoutHeight);
  const textFrameY = textOverflowOffset(verticalAlign, element.height, textFrameContentHeight) - textBleedPadding;
  const textFrameHeight = textFrameContentHeight + textBleedPadding * 2;
  const textStrokeWidth = payload.textStrokeWidth ?? 0;
  const textStrokePosition = payload.textStrokePosition ?? 'outside';
  const textStrokeEnabled = Boolean(payload.textStrokeEnabled) && textStrokeWidth > 0;
  const textStrokeColor = payload.textStrokeColor ?? '#111111';

  const resolvedStrokeWidth = textStrokeEnabled
    ? textStrokePosition === 'center'
      ? textStrokeWidth
      : textStrokeWidth * 2
    : 0;

  const fillAfterStrokeEnabled = textStrokeEnabled && textStrokePosition === 'outside';
  const useInsideStroke = textStrokeEnabled && textStrokePosition === 'inside';

  const richTextLayout = useMemo(
    () => alignRichLayout(preparedRichContent, textFrameHeight, verticalAlign),
    [preparedRichContent, textFrameHeight, verticalAlign],
  );
  const sceneStroke = useMemo(
    () => (textStrokeEnabled
      ? { color: textStrokeColor, width: resolvedStrokeWidth, fillAfter: fillAfterStrokeEnabled }
      : undefined),
    [textStrokeEnabled, textStrokeColor, resolvedStrokeWidth, fillAfterStrokeEnabled],
  );

  const insideStrokeCanvas = useMemo(() => {
    if (!useInsideStroke) return null;

    const width = Math.max(1, Math.ceil(element.width));
    const height = Math.max(1, Math.ceil(textFrameHeight));
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return null;

    drawRichBody(offCtx, richTextLayout, { fill: true, letterSpacing });
    offCtx.globalCompositeOperation = 'source-atop';
    drawRichBody(offCtx, richTextLayout, {
      fill: false,
      stroke: { color: textStrokeColor, width: textStrokeWidth * 2, fillAfter: false },
      letterSpacing,
    });
    offCtx.globalCompositeOperation = 'source-over';
    return offscreen;
  }, [useInsideStroke, element.width, textFrameHeight, richTextLayout, textStrokeColor, textStrokeWidth, letterSpacing]);

  // Match Konva Text's _hitFunc: the whole frame is the hit region, so clicking
  // anywhere on the text box (not just on a glyph) selects it.
  const richTextHitFunc = useCallback((ctx: Context, shape: KonvaShape) => {
    ctx.beginPath();
    ctx.rect(0, 0, element.width, textFrameHeight);
    ctx.closePath();
    ctx.fillStrokeShape(shape);
  }, [element.width, textFrameHeight]);

  const richTextSceneFunc = useCallback((ctx: Context, shape: KonvaShape) => {
    const target = ctx._context;
    if (useInsideStroke) {
      if (insideStrokeCanvas) target.drawImage(insideStrokeCanvas, 0, 0);
    } else {
      drawRichBody(target, richTextLayout, { fill: true, stroke: sceneStroke, letterSpacing });
    }
    ctx.fillStrokeShape(shape);
  }, [useInsideStroke, insideStrokeCanvas, richTextLayout, sceneStroke, letterSpacing]);

  // With no message up, its box goes too: an empty banner still looks like something was sent.
  if (payload.binding?.kind === 'stage-message' && resolvedText === '') return null;

  return (
    <>
      <Rect
        name="element-bounds"
        x={0}
        y={0}
        width={element.width}
        height={element.height}
        fill={node.visual.fillEnabled ? node.visual.fillColor : 'transparent'}
        stroke={node.visual.strokeEnabled ? node.visual.strokeColor : undefined}
        strokeWidth={node.visual.strokeEnabled ? node.visual.strokeWidth : 0}
        cornerRadius={Math.max(0, node.visual.borderRadius)}
        shadowEnabled={node.visual.shadowEnabled}
        shadowColor={node.visual.shadowColor}
        shadowBlur={node.visual.shadowBlur}
        shadowOffsetX={node.visual.shadowOffsetX}
        shadowOffsetY={node.visual.shadowOffsetY}
        listening={false}
      />
      <Shape
        visible={!hideText}
        x={0}
        y={textFrameY}
        width={element.width}
        height={textFrameHeight}
        sceneFunc={richTextSceneFunc}
        hitFunc={richTextHitFunc}
        shadowEnabled={payload.textShadowEnabled}
        shadowColor={payload.textShadowColor}
        shadowBlur={payload.textShadowBlur}
        shadowOffsetX={payload.textShadowOffsetX}
        shadowOffsetY={payload.textShadowOffsetY}
      />
    </>
  );
}
