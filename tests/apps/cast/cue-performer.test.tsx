// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CueKind, CuePayload } from '@lumacast/automation';
import type { Timer, TimerRunState } from '@lumacast/composition';
import type { StreamShortcutProfile } from '@lumacast/stream-model';
import type { StudioLiveState } from '@lumacast/stream-studio';
import { useCuePerformer } from '../../../apps/cast/renderer/features/automation/use-cue-performer';
import { registerStudioStarter, useStreamControl } from '../../../apps/cast/renderer/contexts/stream-control';
import { useNativeShortcuts } from '../../../apps/cast/renderer/runtime/native-shortcuts';

const deck = { type: 'presentation', id: 'deck' } as const;
const slides = ['one', 'two', 'three'].map((id) => ({ id, presentationId: 'deck', lyricId: null }));
const live = vi.hoisted(() => ({ slide: null as { itemRef: { type: string; id: string }; slideId: string } | null, timers: {} as Record<string, unknown>, intent: vi.fn() }));
const activate = vi.fn();
const timer = (id: string): Timer => ({
  id, name: id, kind: 'countdown', durationSeconds: 60, targetTime: null, elapsedStartSeconds: 0, elapsedEndSeconds: null, allowOverrun: false,
  format: 'mm:ss', thresholds: [], order: 0, createdAt: '', updatedAt: '',
} as unknown as Timer);

vi.mock('../../../apps/cast/renderer/contexts/session/live-ports', () => ({
  readLiveState: () => ({ slide: live.slide, timers: live.timers }),
  performLiveIntent: live.intent,
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({ activateScheduledSlide: activate }) }));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({
  slidesForItemRef: () => slides, liveSlidesById: new Map(slides.map((slide) => [slide.id, slide])), timersById: new Map([['sermon', timer('sermon')]]),
}) }));

const run = vi.fn(async (_command: unknown) => ({ ok: true as const }));
const studio = { collectionId: 'c', programSceneId: 'wide', channels: {}, destinationsReady: true } as unknown as StudioLiveState;
let unregister = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  live.slide = { itemRef: deck, slideId: 'one' };
  live.timers = {};
  live.intent.mockReturnValue({ ok: true });
  unregister = registerStudioStarter(() => undefined);
  useStreamControl.setState({ run, live: studio });
  useNativeShortcuts.setState({ profile: { scenes: [{ id: 'wide', name: 'Wide', sources: [{ id: 'mic', name: 'Mic', audio: true }] }] } as unknown as StreamShortcutProfile });
});
afterEach(() => { cleanup(); unregister(); });

function mount() {
  const { result } = renderHook(useCuePerformer, { wrapper: StrictMode });
  return async (kind: CueKind, payload: CuePayload = {}) => {
    let outcome: { error?: Error } | null = null;
    void result.current({ kind, payload }).then(() => { outcome = {}; }, (error: Error) => { outcome = { error }; });
    // Effects, which a cue waits for, run only when an `act` ends.
    for (let step = 0; step < 10 && !outcome; step += 1) await act(async () => undefined);
    const { error } = outcome ?? { error: new Error('The cue never finished') };
    if (error) throw error;
  };
}

it('moves through the live item and stops at its ends', async () => {
  const perform = mount();
  await perform('slide.next');
  expect(activate).toHaveBeenLastCalledWith(deck, 'two');
  await perform('slide.previous');
  expect(activate).toHaveBeenCalledOnce();
  live.slide = { itemRef: deck, slideId: 'three' };
  await perform('slide.next');
  expect(activate).toHaveBeenCalledOnce();
  await perform('slide.show', { slideId: 'one' });
  expect(activate).toHaveBeenLastCalledWith(deck, 'one');
  live.slide = null;
  await expect(perform('slide.next')).rejects.toThrow('No slide is live');
  await expect(perform('slide.show', { slideId: 'gone' })).rejects.toThrow('That slide is no longer in the project');
});

it('starts a timer that has run out from the top again', async () => {
  const perform = mount();
  await perform('timer.start', { timerId: 'sermon' });
  expect(live.intent.mock.calls).toEqual([[{ type: 'timer.start', timerId: 'sermon' }]]);
  live.timers = { sermon: { status: 'running', startedAtMs: Date.now() - 61_000, accumulatedMs: 0 } satisfies TimerRunState };
  await perform('timer.start', { timerId: 'sermon' });
  expect(live.intent.mock.calls.slice(1)).toEqual([[{ type: 'timer.reset', timerId: 'sermon' }], [{ type: 'timer.start', timerId: 'sermon' }]]);
  live.intent.mockReturnValue({ ok: false, reason: 'Sam controls Show' });
  await expect(perform('timer.pause', { timerId: 'sermon' })).rejects.toThrow('Sam controls Show');
  await expect(perform('timer.pause', { timerId: 'gone' })).rejects.toThrow('That timer is no longer in the project');
});

it('finds scenes and sources, by name when they were made on another computer', async () => {
  const perform = mount();
  await perform('scene.show', { sceneId: 'theirs', name: 'Wide' });
  await perform('source.hide', { sceneId: 'wide', sceneName: 'Wide', sourceId: 'mic', name: 'Mic' });
  await perform('source.unmute', { sceneId: 'theirs', sceneName: 'Wide', sourceId: 'theirs', name: 'Mic' });
  expect(run.mock.calls.map(([command]) => command)).toEqual([
    { type: 'transition', sceneId: 'wide' },
    { type: 'setSourceVisible', sceneId: 'wide', sourceId: 'mic', visible: false },
    { type: 'setMixer', sourceId: 'mic', muted: false },
  ]);
  await expect(perform('scene.show', { sceneId: 'gone', name: 'Balcony' })).rejects.toThrow('Stream has no scene named Balcony');
  await expect(perform('source.show', { sceneId: 'wide', sceneName: 'Wide', sourceId: 'gone', name: 'Camera' })).rejects.toThrow('Stream has no source named Camera in Wide');
});

it('starts outputs, and does not load Stream to stop something that cannot be running', async () => {
  const perform = mount();
  await perform('output.start', { output: 'recording' });
  await perform('output.stop', { output: 'recording' });
  await perform('replay.save');
  expect(run.mock.calls.map(([command]) => command)).toEqual([{ type: 'startChannel', channelId: 'recording' }, { type: 'stopChannel', channelId: 'recording' }, { type: 'saveReplay' }]);
  run.mockClear();
  await expect(perform('output.start', { output: 'ndi' })).rejects.toThrow('Stream no longer has NDI as a channel');
  useStreamControl.setState({ run: null, live: null });
  await perform('output.stop', { output: 'recording' });
  await expect(perform('replay.save')).rejects.toThrow('Start the replay buffer first');
  expect(run).not.toHaveBeenCalled();
});
