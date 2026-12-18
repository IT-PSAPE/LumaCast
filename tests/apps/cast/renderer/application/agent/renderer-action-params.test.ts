import { describe, expect, it, vi } from 'vitest';
import type { RendererActionId } from '@lumacast/protocol';
import { executeRendererAction, InvalidActionParamsError, type RendererActionContexts } from '../../../../../../apps/cast/renderer/application/agent/renderer-action-executors';

// Parameters are decoded with the action's schema before an executor touches a
// context. The cases below are the ones the dispatcher answers as
// `denied: 'invalid-params'`: shape errors the decoder catches, and the three
// checks the executors add on top of it (non-empty id, integer index,
// non-negative seek time).

function contexts() {
  const spies = {
    activateOverlay: vi.fn(),
    seekTo: vi.fn(),
    setVolume: vi.fn(),
    activateSlide: vi.fn(),
    selectElements: vi.fn(),
  };
  const value = {
    playback: { layers: { activateOverlay: spies.activateOverlay }, video: { seekTo: spies.seekTo, setVolume: spies.setVolume }, audio: {}, stage: {} },
    slides: { slides: [{ id: 'a' }, { id: 'b' }], activateSlide: spies.activateSlide },
    elements: { selectElements: spies.selectElements, effectiveElements: [] },
  } as unknown as RendererActionContexts;
  return { spies, value };
}

const invalid: Array<[string, RendererActionId, unknown]> = [
  ['params that are not an object', 'overlay.activate', 'overlay-1'],
  ['a missing id', 'overlay.activate', {}],
  ['an id of the wrong type', 'overlay.activate', { overlayId: 7 }],
  ['an empty id', 'overlay.activate', { overlayId: '' }],
  ['an empty id inside an id list', 'element.selectMany', { elementIds: ['a', ''] }],
  ['an id list that is not an array', 'element.selectMany', { elementIds: 'a' }],
  ['an empty id in an item reference', 'navigation.browseItem', { ref: { type: 'lyric', id: '' } }],
  ['an item reference of an unknown type', 'navigation.browseItem', { ref: { type: 'overlay', id: 'x' } }],
  ['a negative seek time', 'video.seek', { seconds: -1 }],
  ['a seek time that is not finite', 'video.seek', { seconds: Number.POSITIVE_INFINITY }],
  ['a volume above 1', 'video.setVolume', { volume: 2 }],
  ['a volume below 0', 'audio.setVolume', { volume: -0.1 }],
  ['a fractional slide index', 'slide.jumpTo', { index: 1.5 }],
  ['a negative slide index', 'slide.jumpTo', { index: -1 }],
  ['a slide index past the end', 'slide.jumpTo', { index: 2 }],
  ['neither slideId nor index', 'slide.select', {}],
  ['a slide id that is not loaded', 'slide.activate', { slideId: 'missing' }],
  ['a mode that does not exist', 'overlay.setMode', { mode: 'many' }],
  ['a non-numeric nudge', 'element.nudge', { dx: '1', dy: 0 }],
  ['both text and runs', 'element.setRichText', { elementId: 'e', text: 'a', runs: [{ text: 'a' }] }],
  ['neither text nor runs', 'element.setRichText', { elementId: 'e' }],
  ['a run without text', 'element.setRichText', { elementId: 'e', runs: [{ weight: 700 }] }],
];

describe('renderer action parameter validation', () => {
  it.each(invalid)('rejects %s', async (_name, actionId, params) => {
    const { spies, value } = contexts();
    await expect(executeRendererAction(actionId, params, value)).rejects.toBeInstanceOf(InvalidActionParamsError);
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });

  it('runs with valid parameters and treats absent params as an empty object', async () => {
    const { spies, value } = contexts();
    await expect(executeRendererAction('overlay.activate', { overlayId: 'o1' }, value)).resolves.toEqual({ overlayId: 'o1' });
    await expect(executeRendererAction('video.seek', { seconds: 0 }, value)).resolves.toEqual({ seconds: 0 });
    await expect(executeRendererAction('slide.activate', { index: 1 }, value)).resolves.toEqual({ slideId: 'b', index: 1 });
    await expect(executeRendererAction('slide.activate', { slideId: 'a', index: 9 }, value)).resolves.toEqual({ slideId: 'a', index: 0 });
    expect(spies.activateOverlay).toHaveBeenCalledWith('o1');
    expect(spies.seekTo).toHaveBeenCalledWith(0);
    expect(spies.activateSlide).toHaveBeenNthCalledWith(1, 1);
    expect(spies.activateSlide).toHaveBeenNthCalledWith(2, 0);
    await expect(executeRendererAction('slide.take', undefined, {
      ...value, slides: { currentSlide: { id: 'a' }, currentSlideIndex: 0, takeSlide: vi.fn() },
    } as unknown as RendererActionContexts)).resolves.toEqual({ slideId: 'a', index: 0 });
  });
});
