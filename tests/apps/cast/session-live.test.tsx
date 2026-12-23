// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionLiveIntent } from '@lumacast/protocol';
import {
  asClient, asHost, createProject, installMain, installMedia, liveState, openShow, resetStores, settle, audioElement, videoElement, type FakeMain,
} from './fixtures/session-show';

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

/** What an operator does, the intent it must become, and what is live on the host afterwards. */
const ACTIONS: [string, (open: Open) => void, SessionLiveIntent, (open: Open) => unknown, unknown][] = [
  ['activate slide', ({ show }) => show.slides.activateSlide(1), { type: 'slide.take', itemRef: deck, slideId: 'two', playlistEntryId: null, kind: 'activate' }, ({ show }) => show.slides.liveSlide?.id, 'two'],
  ['take slide', ({ show }) => show.slides.takeSlide(), { type: 'slide.take', itemRef: deck, slideId: 'one', playlistEntryId: null, kind: 'take' }, ({ show }) => show.slides.liveSlide?.id, 'one'],
  ['clear layer', ({ show }) => show.playback.layers.clearLayer('media'), { type: 'layer.clear', layer: 'media' }, ({ show }) => show.playback.layers.mediaLayerAssetId, null],
  ['clear all', ({ show }) => show.clearAll(), { type: 'layer.clearAll' }, ({ show }) => [show.playback.audio.currentAudioAssetId, show.playback.layers.activeOverlays.length], [null, 0]],
  ['show content', ({ show }) => show.playback.layers.showContentLayer(), { type: 'layer.showContent' }, ({ show }) => show.playback.layers.contentLayerVisible, true],
  ['set media', ({ show }) => show.playback.layers.setMediaLayerAsset('i'), { type: 'media.set', assetId: 'i' }, ({ show }) => show.playback.layers.mediaLayerAssetId, 'i'],
  ['activate overlay', ({ show }) => show.playback.layers.activateOverlay('logo'), { type: 'overlay.activate', overlayId: 'logo' }, ({ show }) => show.playback.layers.activeOverlays.map(({ overlay }) => overlay.id), ['logo']],
  ['clear overlay', ({ show }) => show.playback.layers.clearOverlay('logo'), { type: 'overlay.clear', overlayId: 'logo' }, ({ show }) => show.playback.layers.activeOverlays, []],
  ['clear overlays', ({ show }) => show.playback.layers.clearAllOverlays(), { type: 'overlay.clearAll' }, ({ show }) => show.playback.layers.activeOverlays, []],
  ['overlay mode', ({ show }) => show.playback.layers.setOverlayMode('multiple'), { type: 'overlay.setMode', mode: 'multiple' }, ({ show }) => show.playback.layers.overlayMode, 'multiple'],
  ['set stage', ({ show }) => show.stage.setCurrentStageId('front'), { type: 'stage.set', stageId: 'front' }, ({ show }) => show.stage.currentStageId, 'front'],
  ['message the stage', ({ show }) => show.stage.sendMessage('Two minutes', 30), { type: 'stage.message', text: 'Two minutes', seconds: 30 }, ({ show }) => show.stage.message, { text: 'Two minutes', sentAtMs: 1_700_000_000_000, clearAtMs: 1_700_000_030_000 }],
  ['clear stage message', ({ show }) => show.stage.clearMessage(), { type: 'stage.clearMessage' }, ({ show }) => show.stage.message, null],
  ['arm audio', ({ show }) => show.playback.audio.armAudio('a'), { type: 'transport.arm', transport: 'audio', assetId: 'a' }, ({ show }) => show.playback.audio.currentAudioAssetId, 'a'],
  ['arm video', ({ show }) => show.playback.video.armVideo('v'), { type: 'transport.arm', transport: 'video', assetId: 'v' }, ({ show }) => show.playback.video.currentVideoAssetId, 'v'],
  ['clear audio', ({ show }) => show.playback.audio.clearAudio(), { type: 'transport.clear', transport: 'audio' }, ({ show }) => show.playback.audio.currentAudioAssetId, null],
  ['clear video', ({ show }) => show.playback.video.clearVideo(), { type: 'transport.clear', transport: 'video' }, ({ show }) => show.playback.video.currentVideoAssetId, null],
  ['seek', ({ show }) => show.playback.audio.seekTo(-3), { type: 'transport.seek', transport: 'audio', seconds: 0 }, ({ show }) => show.playback.audio.getCurrentTime(), 0],
  ['volume', ({ show }) => show.playback.video.setVolume(4), { type: 'transport.setVolume', transport: 'video', volume: 1 }, ({ show }) => show.playback.video.volume, 1],
  ['start timer', ({ show }) => show.timers.start('five'), { type: 'timer.start', timerId: 'five' }, ({ show }) => show.timers.runStates.five?.status, 'running'],
  ['pause timer', ({ show }) => show.timers.pause('five'), { type: 'timer.pause', timerId: 'five' }, ({ show }) => show.timers.runStates.five?.status, 'paused'],
  ['reset timer', ({ show }) => show.timers.reset('five'), { type: 'timer.reset', timerId: 'five' }, ({ show }) => show.timers.runStates.five?.status, 'idle'],
  ['resume schedule', ({ show }) => show.schedules.resumeSync('audio-sync'), { type: 'schedule.resume', kind: 'audio-sync' }, ({ show }) => show.schedules.syncSuspended, false],
  ['run automation', ({ show }) => { void show.automation.actions.runAutomation('auto'); }, { type: 'automation.run', automationId: 'auto' }, ({ show }) => show.run?.outcome, null],
  ['stop automation', ({ show }) => show.automation.actions.stopAutomation('auto', 'revert'), { type: 'automation.stop', automationId: 'auto', action: 'revert' }, ({ show }) => show.run?.outcome ?? null, null],
  ['cancel automations', ({ show }) => show.automation.actions.cancelActiveAutomations(), { type: 'automation.cancelAll' }, ({ show }) => show.run?.outcome ?? null, null],
  ['run cue', ({ show }) => { void show.automation.actions.runCue('show-image'); }, { type: 'cue.run', cueId: 'show-image' }, ({ show }) => show.playback.layers.mediaLayerAssetId, 'i'],
];
/** Toggles and steps, resolved from what is live: audio 'a' and video 'v' are playing, looped and audible. */
const TOGGLES: [string, (open: Open) => void, SessionLiveIntent][] = [
  ['audio play', ({ show }) => show.playback.audio.play(), { type: 'transport.setPlaying', transport: 'audio', playing: true }],
  ['audio toggle', ({ show }) => show.playback.audio.togglePlayback(), { type: 'transport.setPlaying', transport: 'audio', playing: false }],
  ['video toggle', ({ show }) => show.playback.video.togglePlayback(), { type: 'transport.setPlaying', transport: 'video', playing: false }],
  ['audio loop', ({ show }) => show.playback.audio.toggleLoop(), { type: 'transport.setLoop', transport: 'audio', loop: false }],
  ['video mute', ({ show }) => show.playback.video.toggleMuted(), { type: 'transport.setMuted', transport: 'video', muted: true }],
  ['audio next', ({ show }) => show.playback.audio.playNext(), { type: 'transport.arm', transport: 'audio', assetId: 'b' }],
  ['video previous', ({ show }) => show.playback.video.playPrevious(), { type: 'transport.arm', transport: 'video', assetId: 'w' }],
  ['timer toggle', ({ show }) => show.timers.toggle('five'), { type: 'timer.pause', timerId: 'five' }],
];

async function browseDeck(open: Open) {
  await act(async () => { open.show.navigation.browseItem(deck); });
  act(() => open.show.slides.setCurrentSlideIndex(0));
}
async function join(roles?: Parameters<typeof asClient>[0]) {
  const open = await openShow();
  main.emit('state', asClient(roles));
  main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject() });
  await browseDeck(open);
  return open;
}

describe('an operator who is not the host', () => {
  it.each(ACTIONS)('sends "%s" to the host and changes nothing here', async (_name, run, intent) => {
    const open = await join();
    const state = liveState({ audio: playing('a'), video: playing('v') });
    main.emit('live', state);
    const live = () => {
      const { slides, playback, stage, timers, schedules, run: view } = open.show;
      return [slides.liveSlide, playback.layers.mediaLayerAssetId, playback.layers.contentLayerVisible, playback.layers.activeOverlays,
        playback.audio.currentAudioAssetId, playback.video.currentVideoAssetId, playback.video.volume, stage.currentStageId,
        timers.runStates, schedules.syncSuspended, view];
    };
    const before = live();
    await act(async () => run(open));
    expect(main.sent).toEqual([intent]);
    expect(live()).toEqual(before);
    expect(open.notices).toEqual([]);
  });

  it.each(TOGGLES)('resolves "%s" before sending it', async (_name, run, intent) => {
    const open = await join();
    main.emit('live', liveState({
      audio: playing('a'), video: playing('v'), timers: { five: { status: 'running', startedAtMs: Date.now(), accumulatedMs: 0 } },
    }));
    await act(async () => run(open));
    expect(main.sent).toEqual([intent]);
  });

  it.each([...ACTIONS, ...TOGGLES].map(([name, run]) => [name, run] as const))('is refused "%s" without the role, and told who has it', async (_name, run) => {
    const open = await join([]);
    main.emit('live', liveState({ audio: playing('a'), video: playing('v') }));
    await act(async () => run(open));
    expect(main.sent).toEqual([]);
    expect(open.notices).toEqual([expect.stringMatching(/^Ana controls /)]);
  });

  it('starts every timer with one intent each, and reports one refusal', async () => {
    const open = await join();
    main.answer = async () => ({ ok: false, reason: 'Not now' });
    await act(async () => open.show.timers.startAll());
    expect(main.sent).toEqual([{ type: 'timer.start', timerId: 'five' }, { type: 'timer.start', timerId: 'ten' }]);
    expect(open.notices).toEqual(['Not now']);
  });
});

describe('the host', () => {
  const perform = async (intent: SessionLiveIntent, { memberId = 'ana', waitedMs = 0 } = {}) => {
    main.emit('perform', { requestId: `request-${main.performed.length}`, memberId, receivedAtMs: Date.now() - waitedMs, kind: 'live', intent });
    await settle();
    return main.performed.at(-1)!.result;
  };
  async function host(roles: Parameters<typeof asHost>[0] = []) {
    const open = await openShow();
    main.emit('state', asHost(roles));
    main.emit('project', { epoch: 1, seq: 7, kind: 'reset', snapshot: createProject() });
    await browseDeck(open);
    return open;
  }

  it.each(ACTIONS)('runs "%s" for another operator', async (_name, _run, intent, read, expected) => {
    const open = await host();
    await act(async () => {
      const { commands } = open.show;
      if (intent.type === 'layer.clear' || intent.type === 'layer.clearAll') { commands.setMediaLayerAsset('i'); commands.armAudio('a'); }
      if (intent.type.startsWith('overlay.clear') || intent.type === 'layer.clearAll') commands.activateOverlay('logo');
      if (intent.type === 'transport.clear') { commands.armAudio('a'); commands.armVideo('v'); }
      if (intent.type === 'layer.showContent') commands.clearLayer('content');
    });
    expect(await perform(intent)).toEqual({ ok: true });
    expect(read(open)).toEqual(expected);
    expect(open.notices).toEqual([]);
    expect(main.sent).toEqual([]);
  });

  it('is held to its own roles', async () => {
    const open = await host([]);
    await act(async () => open.show.slides.activateSlide(1));
    expect(open.show.slides.liveSlide).toBeNull();
    expect(open.notices).toEqual(['Ana controls Show']);
  });

  it.each<[SessionLiveIntent, (open: Open) => unknown]>([
    [{ type: 'media.set', assetId: 'i' }, ({ show }) => show.playback.layers.mediaLayerAssetId],
    [{ type: 'automation.run', automationId: 'auto' }, ({ show }) => show.run],
  ])('does not run $type once main has given up on it', async (intent, read) => {
    const open = await host();
    expect(await perform(intent, { waitedMs: 4_000 })).toEqual({ ok: false, reason: 'The host is busy. Try again' });
    expect(read(open)).toBeNull();
    expect(await perform(intent, { waitedMs: 3_900 })).toEqual({ ok: true });
    expect(read(open)).not.toBeNull();
  });

  it.each([['another operator', 'ana', 'ben', 'Ben'], ['its own operator', 'ben', 'ana', 'Ana']] as const)(
    'refuses %s whose role moved while the action waited', async (_who, memberId, owner, name) => {
      const open = await host(owner === 'ana' ? ['show', 'automation'] : []);
      main.emit('state', asHost(owner === 'ben' ? ['show', 'automation'] : []));
      expect(await perform({ type: 'media.set', assetId: 'i' }, { memberId })).toEqual({ ok: false, reason: `${name} controls Show` });
      expect(await perform({ type: 'automation.run', automationId: 'auto' }, { memberId })).toEqual({ ok: false, reason: `${name} controls Automation` });
      expect([open.show.playback.layers.mediaLayerAssetId, open.show.run]).toEqual([null, null]);
      expect(await perform({ type: 'media.set', assetId: 'i' }, { memberId: owner })).toEqual({ ok: true });
    },
  );

  it('takes a slide from a playlist it is not browsing, without moving its own browsing', async () => {
    const open = await host();
    const browsed = open.show.navigation.currentItemRef;
    expect(await perform({
      type: 'slide.take', itemRef: { type: 'presentation', id: 'other' }, slideId: 'else', playlistEntryId: 'far-row', kind: 'take',
    })).toEqual({ ok: true });
    expect(open.show.slides.liveSlide?.id).toBe('else');
    expect(open.show.navigation.currentOutputPlaylistEntryId).toBe('far-row');
    expect(open.show.navigation.currentItemRef).toEqual(browsed);
  });

  it.each<SessionLiveIntent>([
    { type: 'slide.take', itemRef: deck, slideId: 'gone', playlistEntryId: null, kind: 'take' },
    { type: 'media.set', assetId: 'gone' }, { type: 'overlay.activate', overlayId: 'gone' },
    { type: 'transport.arm', transport: 'audio', assetId: 'v' }, { type: 'timer.start', timerId: 'gone' },
    { type: 'automation.run', automationId: 'gone' }, { type: 'cue.run', cueId: 'gone' },
  ])('says why it cannot run $type on something deleted', async (intent) => {
    await host();
    expect(await perform(intent)).toEqual({ ok: false, reason: expect.stringContaining('no longer in the project') });
  });

  it('publishes one state for one action, naming the content it relies on', async () => {
    const open = await host(['show']);
    await settle(100);
    main.published.length = 0;
    await act(async () => { open.show.slides.activateSlide(1); open.show.playback.layers.setMediaLayerAsset('i'); });
    await settle(40);
    expect(main.published).toHaveLength(1);
    expect(main.published[0]).toMatchObject({
      contentSeq: 7, mediaAssetId: 'i', slide: { itemRef: deck, slideId: 'two', playlistEntryId: null },
    });
  });

  it('samples media on a slow clock, not on every time update', async () => {
    const open = await host(['show']);
    await act(async () => open.show.playback.audio.armAudio('a'));
    await settle(100);
    main.published.length = 0;
    for (let time = 1; time <= 20; time += 1) {
      act(() => { audioElement().currentTime = time; audioElement().dispatchEvent(new Event('timeupdate')); });
      await settle(50);
    }
    expect(main.published).toEqual([]);
    await settle(5_000);
    expect(main.published).toHaveLength(1);
    expect(main.published[0]!.audio).toMatchObject({ assetId: 'a', playing: true, positionSeconds: 20 });
  });
});

describe('outside a session', () => {
  it('keeps every action the same function while media plays', async () => {
    const open = await openShow();
    await act(async () => { open.show.playback.audio.armAudio('a'); open.show.playback.video.armVideo('v'); });
    await settle();
    const actions = () => {
      const { audio, video } = open.show.playback;
      return Object.entries({ ...audio, ...Object.fromEntries(Object.entries(video).map(([key, value]) => [`video ${key}`, value])), clearAll: open.show.clearAll })
        .filter(([key, value]) => typeof value === 'function' && !key.endsWith('getCurrentTime') && !key.endsWith('isPlaybackRunning'));
    };
    const before = actions();
    act(() => {
      for (const element of [audioElement(), videoElement()]) {
        element.currentTime = 3;
        element.dispatchEvent(new Event('timeupdate'));
      }
    });
    expect([open.show.playback.audio.currentTime, open.show.playback.video.currentTime]).toEqual([3, 3]);
    const changed = actions().filter(([, action], index) => action !== before[index]![1]).map(([key]) => key);
    expect(changed).toEqual([]);
  });

  it('changes an action only with what that action itself reads', async () => {
    const open = await openShow();
    const { clearAll, stage: { setCurrentStageId }, playback: { layers: { clearAllLayers, showContentLayer }, audio: { clearAudio, toggleMuted, toggleLoop } } } = open.show;
    await act(async () => {
      open.show.playback.layers.setOverlayMode('multiple');
      open.show.playback.audio.toggleMuted();
      open.show.playback.audio.toggleLoop();
      open.show.stage.setCurrentStageId('front');
    });
    const { playback } = open.show;
    expect([playback.layers.overlayMode, playback.audio.muted, playback.audio.loopEnabled, open.show.stage.currentStageId]).toEqual(['multiple', true, false, 'front']);
    expect(open.show.clearAll).toBe(clearAll);
    expect(open.show.stage.setCurrentStageId).toBe(setCurrentStageId);
    expect([playback.layers.clearAllLayers, playback.layers.showContentLayer]).toEqual([clearAllLayers, showContentLayer]);
    expect([playback.audio.clearAudio, playback.audio.toggleMuted, playback.audio.toggleLoop]).toEqual([clearAudio, toggleMuted, toggleLoop]);
  });

  it.each(ACTIONS)('runs "%s" here and tells nobody', async (_name, run, _intent, read, expected) => {
    const open = await openShow();
    await browseDeck(open);
    await act(async () => run(open));
    await settle(6_000);
    expect(read(open)).toEqual(expected);
    expect([main.sent, main.published, open.notices]).toEqual([[], [], []]);
  });
});
