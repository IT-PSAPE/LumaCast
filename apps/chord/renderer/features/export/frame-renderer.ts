// The off-DOM frame renderer the export encoder reads from. It mounts
// ChordStage (the same Konva surface the live preview draws) into a detached,
// hidden container and exposes a synchronous `renderAt`. Kept apart from
// export-engine.ts so that file holds only the mediabunny pipeline.
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type Konva from 'konva';
import type { ChordProject } from '../../../shared/project';
import { buildFrameScene } from '../../rendering/build-frame-scene';
import { ChordStage } from '../../rendering/chord-stage';

const EXPORT_SLIDE_ID = 'chord-export';

// ── Off-DOM frame renderer ──────────────────────────────────────────────
// Mounts ChordStage into a detached, hidden container via createRoot, and
// exposes a synchronous `renderAt` that flushes a render and hands back the
// layer's live canvas element for the encoder to read from.

export interface FrameRenderer {
  renderAt(timeMs: number, backgroundFrame: CanvasImageSource | null): HTMLCanvasElement;
  dispose(): void;
}

export function mountFrameRenderer(project: ChordProject, backgroundUrl: string | null, width: number, height: number): FrameRenderer {
  const container = document.createElement('div');
  container.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px;pointer-events:none;`;
  document.body.appendChild(container);
  let root: Root;
  try { root = createRoot(container); }
  catch (error) { container.remove(); throw error; }
  const stageRef: { current: Konva.Stage | null } = { current: null };
  let pinnedPixelRatio = false;

  function renderAt(timeMs: number, backgroundFrame: CanvasImageSource | null): HTMLCanvasElement {
    const scene = buildFrameScene(project, timeMs, { slideId: EXPORT_SLIDE_ID, backgroundUrl });
    flushSync(() => {
      root.render(createElement(ChordStage, { scene, viewport: { width, height }, backgroundFrame, stageRef }));
    });
    const stage = stageRef.current;
    if (!stage) throw new Error('Export render surface failed to mount.');
    const layer = stage.getLayers()[0];
    if (!pinnedPixelRatio) {
      // Match the encoder's requested pixel dimensions exactly regardless of
      // the OS's device pixel ratio; otherwise a Retina host would encode a
      // frame at 2x (or 3x) the configured export resolution.
      const canvas = layer.getCanvas();
      if (canvas.getPixelRatio() !== 1) canvas.setPixelRatio(1);
      pinnedPixelRatio = true;
    }
    // CanvasSource snapshots immediately; a deferred batchDraw can encode the
    // preceding frame (or a blank first frame) rather than this timestamp.
    layer.draw();
    return layer.getNativeCanvasElement();
  }

  function dispose(): void {
    try { root.unmount(); }
    finally { container.remove(); }
  }

  return { renderAt, dispose };
}
