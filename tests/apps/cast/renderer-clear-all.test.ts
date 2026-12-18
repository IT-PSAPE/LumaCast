import { describe, expect, it, vi } from 'vitest';
import {
  executeRendererAction, type RendererActionContexts,
} from '../../../apps/cast/renderer/application/agent/renderer-action-executors';

vi.mock('../../../apps/cast/renderer/rendering/slide-render', () => ({
  SlideRenderError: class SlideRenderError extends Error {},
  renderContactSheet: vi.fn(),
  renderSlideToImage: vi.fn(),
}));

describe('renderer clear all', () => {
  it('stops audio and clears layers', async () => {
    const clearAudio = vi.fn();
    const clearAllLayers = vi.fn();
    const contexts = { playback: { audio: { clearAudio }, layers: { clearAllLayers } } } as unknown as RendererActionContexts;

    await expect(executeRendererAction('layer.clearAll', {}, contexts)).resolves.toEqual({ cleared: 'all' });
    expect(clearAudio).toHaveBeenCalledTimes(1);
    expect(clearAllLayers).toHaveBeenCalledTimes(1);
  });
});
