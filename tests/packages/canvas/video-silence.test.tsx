// @vitest-environment jsdom
import { memo } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderSceneNodeContent, SceneVideoSilenceContext } from '@lumacast/canvas';
import { SceneOutputStage } from '../../../packages/canvas/src/scene-output-stage';
import { renderingElement, renderingSlide } from '../../apps/cast/fixtures/rendering-scenes';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';

const seen = vi.hoisted(() => [] as { src: string | null; muted: boolean }[]);
const claims = vi.hoisted(() => [] as unknown[]);
vi.mock('../../../packages/canvas/src/use-k-video', async (original) => ({
  ...await original<object>(),
  useKVideo: (src: string | null, options: { muted: boolean }, _layerOwned: boolean, claim: unknown) => {
    claims.push(claim);
    seen.push({ src, muted: options.muted });
    return { status: 'loading' };
  },
}));

beforeEach(() => {
  seen.length = 0;
  claims.length = 0;
  const context: unknown = new Proxy({}, { get: (_target, key) => (key === 'canvas' ? document.createElement('canvas') : () => ({ width: 0, data: [0, 0, 0, 0] })), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const scene = (muted = false) => buildRenderScene(renderingSlide('slide'), [
  renderingElement('clip', 'video', { src: 'clip', autoplay: true, loop: true, muted, playbackRate: 1 }),
]);
const Stage = memo(function Stage({ scene: shown, surface }: { scene: ReturnType<typeof scene>; surface: 'show' | 'stage' }) {
  return <SceneOutputStage scene={shown} surface={surface} width={100} height={100} redrawVersion={0} />;
});

it('mutes and unmutes videos that did not otherwise change, through the canvas', () => {
  const shown = scene();
  const draw = (silent: boolean) => <SceneVideoSilenceContext.Provider value={silent}><Stage scene={shown} surface="show" /></SceneVideoSilenceContext.Provider>;
  const view = render(draw(false));
  expect(seen.at(-1)).toEqual({ src: 'clip', muted: false });
  view.rerender(draw(true));
  expect(seen.at(-1)).toEqual({ src: 'clip', muted: true });
  view.rerender(draw(false));
  expect(seen.at(-1)).toEqual({ src: 'clip', muted: false });
});

it('leaves videos as authored when no app asks for silence', () => {
  render(<Stage scene={scene()} surface="show" />);
  expect(seen.at(-1)?.muted).toBe(false);
  render(<Stage scene={scene(true)} surface="show" />);
  expect(seen.at(-1)?.muted).toBe(true);
  render(<Stage scene={scene()} surface="stage" />);
  expect(seen.at(-1)?.muted).toBe(true);
});

it('leaves the video kept warm for the next slide alone when a still is drawn', () => {
  const [node] = scene().nodes;
  render(<>{renderSceneNodeContent(node!, 'monitor', { videoAutoplay: false })}</>);
  expect(claims.at(-1)).toBeNull();
  render(<>{renderSceneNodeContent(node!, 'monitor', {})}</>);
  expect(claims.at(-1)).not.toBeNull();
});
