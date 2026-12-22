// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSnapshot, RendererActionId, SessionActionResult, SessionLiveIntent } from '@lumacast/protocol';
import {
  asClient, asHost, binding, createProject, installMain, installMedia, liveState, openShow, resetStores, settle, type FakeMain,
} from './fixtures/session-show';
import { executeRendererAction, type RendererActionContexts } from '@renderer/application/agent/renderer-action-executors';

type Open = Awaited<ReturnType<typeof openShow>>;
let main: FakeMain;
beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  installMedia();
  main = installMain(createProject());
});
afterEach(() => { cleanup(); resetStores(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const deck = { type: 'presentation', id: 'deck' } as const;
const playing = (assetId: string) => ({
  assetId, playing: true, loop: true, muted: false, volume: 0.5, positionSeconds: 10, sampledAtMs: 1_700_000_000_000,
});

/** Every live action an agent has, its result, and the request it becomes while audio 'a' and video 'v' are playing. */
const LIVE: [RendererActionId, unknown, unknown, SessionLiveIntent[]][] = [
  ['slide.take', {}, { slideId: 'one', index: 0 }, [{ type: 'slide.take', itemRef: deck, slideId: 'one', playlistEntryId: null, kind: 'take' }]],
  ['slide.activate', { slideId: 'two' }, { slideId: 'two', index: 1 }, [{ type: 'slide.take', itemRef: deck, slideId: 'two', playlistEntryId: null, kind: 'activate' }]],
  ['slide.jumpTo', { index: 2 }, { slideId: 'three', index: 2 }, [{ type: 'slide.take', itemRef: deck, slideId: 'three', playlistEntryId: null, kind: 'activate' }]],
  ['overlay.activate', { overlayId: 'logo' }, { overlayId: 'logo' }, [{ type: 'overlay.activate', overlayId: 'logo' }]],
  ['overlay.clear', { overlayId: 'logo' }, { overlayId: 'logo' }, [{ type: 'overlay.clear', overlayId: 'logo' }]],
  ['overlay.clearAll', {}, { cleared: 'overlays' }, [{ type: 'overlay.clearAll' }]],
  ['overlay.setMode', { mode: 'multiple' }, { mode: 'multiple' }, [{ type: 'overlay.setMode', mode: 'multiple' }]],
  ['mediaLayer.set', { assetId: 'i' }, { assetId: 'i' }, [{ type: 'media.set', assetId: 'i' }]],
  ['mediaLayer.clear', {}, { cleared: 'media' }, [{ type: 'layer.clear', layer: 'media' }]],
  ['layer.clearContent', {}, { cleared: 'content' }, [{ type: 'layer.clear', layer: 'content' }]],
  ['layer.clearAll', {}, { cleared: 'all' }, [{ type: 'layer.clearAll' }]],
  ...(['audio', 'video'] as const).flatMap((transport): typeof LIVE => [
    [`${transport}.arm`, { assetId: transport[0] }, { assetId: transport[0] }, [{ type: 'transport.arm', transport, assetId: transport[0]! }]],
    [`${transport}.clear`, {}, { assetId: null }, [{ type: 'transport.clear', transport }]],
    [`${transport}.play`, {}, { playing: true }, [{ type: 'transport.setPlaying', transport, playing: true }]],
    [`${transport}.pause`, {}, { playing: false }, [{ type: 'transport.setPlaying', transport, playing: false }]],
    [`${transport}.seek`, { seconds: 4 }, { seconds: 4 }, [{ type: 'transport.seek', transport, seconds: 4 }]],
    [`${transport}.setVolume`, { volume: 0.2 }, { volume: 0.2 }, [{ type: 'transport.setVolume', transport, volume: 0.2 }]],
    [`${transport}.toggleMute`, {}, { muted: true }, [{ type: 'transport.setMuted', transport, muted: true }]],
    [`${transport}.toggleLoop`, {}, { loopEnabled: false }, [{ type: 'transport.setLoop', transport, loop: false }]],
    [`${transport}.next`, {}, { moved: 'next' }, [{ type: 'transport.arm', transport, assetId: transport === 'audio' ? 'b' : 'w' }]],
    [`${transport}.previous`, {}, { moved: 'previous' }, [{ type: 'transport.arm', transport, assetId: transport === 'audio' ? 'b' : 'w' }]],
  ]),
  ['audioSync.resume', {}, { suspended: false }, [{ type: 'schedule.resume', kind: null }]],
  ['stage.arm', { stageId: 'front' }, { stageId: 'front' }, [{ type: 'stage.set', stageId: 'front' }]],
  ['stage.clear', {}, { stageId: null }, [{ type: 'stage.set', stageId: null }]],
  ['timer.start', { timerId: 'five' }, { timerId: 'five' }, [{ type: 'timer.start', timerId: 'five' }]],
  ['timer.stop', { timerId: 'five' }, { timerId: 'five' }, [{ type: 'timer.pause', timerId: 'five' }]],
  ['timer.reset', { timerId: 'five' }, { timerId: 'five' }, [{ type: 'timer.reset', timerId: 'five' }]],
  ['timer.resetAll', {}, { reset: 'all' }, [{ type: 'timer.reset', timerId: 'five' }, { type: 'timer.reset', timerId: 'ten' }]],
  ['automation.run', { automationId: 'auto' }, { automationId: 'auto' }, [{ type: 'automation.run', automationId: 'auto' }]],
  ['automation.cancelAll', {}, { cancelled: true }, [{ type: 'automation.cancelAll' }]],
  ['cue.run', { cueId: 'show-image' }, { cueId: 'show-image' }, [{ type: 'cue.run', cueId: 'show-image' }]],
];

/** Runs an action as the dispatcher does, and says how it ended. */
async function start({ show }: Open, actionId: RendererActionId, params: unknown = {}) {
  const ended: { result?: unknown; error?: string } = {};
  const contexts = { ...show, cast: { setStatusText: vi.fn() } } as unknown as RendererActionContexts;
  await act(async () => {
    void executeRendererAction(actionId, params, contexts).then(
      (result) => { ended.result = result; },
      (error: Error) => { ended.error = error.message; },
    );
  });
  return ended;
}

async function browse(open: Open) {
  await act(async () => { open.show.navigation.browseItem(deck); });
  act(() => open.show.slides.setCurrentSlideIndex(0));
}
async function join(roles?: Parameters<typeof asClient>[0]) {
  const open = await openShow();
  main.emit('state', asClient(roles));
  main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject() });
  await browse(open);
  main.emit('live', liveState({ audio: playing('a'), video: playing('v') }));
  return open;
}

describe('an agent on a machine that is not the host', () => {
  it.each(LIVE)('is told "%s" worked only once the host has accepted it', async (actionId, params, result, intents) => {
    const open = await join();
    const answers: ((answer: SessionActionResult) => void)[] = [];
    main.answer = () => new Promise((resolve) => { answers.push(resolve); });
    const ended = await start(open, actionId, params);
    expect(main.sent).toEqual(intents);
    expect(ended).toEqual({});
    await act(async () => { for (const answer of answers) answer({ ok: true }); });
    expect(ended).toEqual({ result });
    expect(open.notices).toEqual([]);
  });

  it.each(LIVE)('is told why "%s" was refused by the host', async (actionId, params) => {
    const open = await join();
    main.answer = async () => ({ ok: false, reason: 'Not now' });
    expect(await start(open, actionId, params)).toEqual({ error: 'Not now' });
    expect(open.notices).toEqual([]);
  });

  it.each(LIVE)('is told who has the role when "%s" is refused here', async (actionId, params) => {
    const open = await join([]);
    expect(await start(open, actionId, params)).toEqual({ error: expect.stringMatching(/^Ana controls (Show|Automation)$/) });
    expect(main.sent).toEqual([]);
    expect(open.notices).toEqual([]);
  });

  it('is told when the host does not answer', async () => {
    const open = await join();
    main.answer = async () => { throw new Error('gone'); };
    expect(await start(open, 'layer.clearAll')).toEqual({ error: 'The host did not answer' });
    expect(open.notices).toEqual([]);
  });

  it('succeeds without asking the host when there is nothing to take', async () => {
    const open = await join();
    main.emit('live', liveState());
    main.answer = async () => ({ ok: false, reason: 'Not now' });
    expect(await start(open, 'audio.next')).toEqual({ result: { moved: 'next' } });
    expect(await start(open, 'slide.next')).toEqual({ result: { index: 1 } });
    expect(main.sent).toEqual([]);
  });

  it('leaves the notice to operators who press a button while the agent waits', async () => {
    const open = await join();
    const answers: ((answer: SessionActionResult) => void)[] = [];
    main.answer = () => new Promise((resolve) => { answers.push(resolve); });
    const ended = await start(open, 'audio.pause');
    await act(async () => open.show.playback.layers.clearAllOverlays());
    await act(async () => { answers[1]!({ ok: false, reason: 'Not that' }); });
    expect(open.notices).toEqual(['Not that']);
    expect(ended).toEqual({});
    await act(async () => { answers[0]!({ ok: true }); });
    expect(ended).toEqual({ result: { playing: false } });
  });
});

it.each(LIVE)('runs "%s" here when there is no session', async (actionId, params) => {
  const open = await openShow();
  await browse(open);
  act(() => { open.show.playback.audio.armAudio('a'); open.show.playback.video.armVideo('v'); });
  const ended = await start(open, actionId, params);
  await settle(20_000);
  expect(ended).toHaveProperty('result');
  expect(main.sent).toEqual([]);
});

describe('clearing for an agent', () => {
  // 'auto' starts with slide one and ends when it is no longer live. Leaving slide one shows an image.
  const base = createProject();
  const project: Partial<AppSnapshot> = {
    automations: base.automations.map((entry) => ({ ...entry, scopeLevel: 'slide', onScopeExit: 'cancel' })),
    triggerBindings: [
      { ...binding('enter', 'slide.activate', 'one', 'auto'), targetType: 'automation' }, binding('exit', 'slide.exit', 'one', 'show-image'),
    ],
  };
  async function goLive(open: Open) {
    await browse(open);
    act(() => { open.show.slides.activateSlide(0); open.show.playback.audio.armAudio('a'); });
    await settle();
    expect(open.show.run?.outcome).toBeNull();
  }
  const outcome = ({ show }: Open) => ({
    slide: show.slides.liveSlide?.id ?? null, content: show.playback.layers.contentLayerVisible,
    media: show.playback.layers.mediaLayerAssetId, overlays: show.playback.layers.activeOverlays.map(({ overlay }) => overlay.id),
    audio: show.playback.audio.currentAudioAssetId, run: show.run?.outcome,
  });

  it.each([
    ['layer.clearContent', { type: 'layer.clear', layer: 'content' }], ['layer.clearAll', { type: 'layer.clearAll' }],
  ] as const)('does the same for "%s" on a host as without a session', async (actionId, intent) => {
    main = installMain(createProject(project));
    const alone = await openShow();
    await goLive(alone);
    await start(alone, actionId);
    await settle();
    const expected = outcome(alone);
    expect(expected).toMatchObject({ slide: null, content: false, media: 'i' });
    expect(expected.run).not.toBeNull();
    alone.unmount();
    resetStores();

    main = installMain(createProject(project));
    const host = await openShow();
    main.emit('state', asHost());
    main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject(project) });
    await goLive(host);
    main.emit('perform', { requestId: 'request', memberId: 'ben', receivedAtMs: Date.now(), kind: 'live', intent });
    await settle();
    expect(main.performed.at(-1)?.result).toEqual({ ok: true });
    expect(outcome(host)).toEqual(expected);
  });
});
