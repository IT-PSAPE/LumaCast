// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScenePreview } from '../../../apps/cast/renderer/features/items/scene-preview';
import type { RenderScene } from '@lumacast/composition';

vi.mock('../../../apps/cast/renderer/components/display/lazy-scene-stage', () => ({
  LazySceneStage: ({ scene }: { scene: { width: number } }) => <span>Preview {scene.width}</span>,
}));
afterEach(cleanup);

it('shows an empty preview until a scene is available', () => {
  const view = render(<ScenePreview scene={null} />);
  expect(screen.getByText('Empty')).toBeTruthy();
  view.rerender(<ScenePreview scene={{ width: 1920, height: 1080 } as RenderScene} />);
  expect(screen.getByText('Preview 1920')).toBeTruthy();
});
