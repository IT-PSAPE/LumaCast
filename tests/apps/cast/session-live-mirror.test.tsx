// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT } from '@lumacast/automation';
import { SESSION_OFF, createEmptyPatch, type AppSnapshot, type SessionState } from '@lumacast/protocol';
import { CrashRecoveryBridge } from '@renderer/application/crash-recovery';
import { followsHost } from '@renderer/contexts/session/session-store';
import { registerStreamPerformer } from '@renderer/contexts/session/stream-performer';
import type { RecoveryInfo } from '@renderer/runtime/cast-gateway';
import { dispatchAutomationTriggerEvent } from '@renderer/utils/automation-events';
import {
  DURATION, asClient, asHost, audioElement, binding, copying, createProject, endMedia, installMain, installMedia, liveState, loadMedia, openShow,
  resetStores, settle, videoElement, type FakeMain,
} from './fixtures/session-show';
// After the fixture, which replaces modules this one uses.
import { useProgramOverlayPlayback } from '@renderer/contexts/playback/playback-context';

const recovery = vi.hoisted(() => ({ request: vi.fn<() => Promise<RecoveryInfo>>() }));
vi.mock('@renderer/runtime/recovery-info', () => ({ requestRecoveryInfo: recovery.request }));

const NOW = 1_700_000_000_000;
/** The host's clock is this far ahead of this machine's. */
const OFFSET = 60_000;
const deck = { type: 'presentation', id: 'deck' } as const;
const live = (slideId: string) => ({ itemRef: deck, slideId, playlistEntryId: null });
const playing = (assetId: string, positionSeconds = 10) => ({
  assetId, playing: true, loop: true, muted: false, volume: 0.5, positionSeconds, sampledAtMs: Date.now() + OFFSET,
});
const everyTrigger = [
  binding('activate', 'slide.activate', 'one', 'show-image'), binding('take', 'slide.take', 'one', 'show-image'),
  binding('exit', 'slide.exit', 'one', 'show-image'), binding('startup', 'app.startup', null, 'show-image'),
];

let main: FakeMain;
const events: string[] = [];
const note = (event: Event) => { events.push(event.type); };
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  installMedia();
  events.length = 0;
  recovery.request.mockResolvedValue({ recovered: false, liveState: null });
  for (const type of [AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT]) window.addEventListener(type, note);
});
afterEach(() => {
  for (const type of [AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT]) window.removeEventListener(type, note);
  cleanup();
  resetStores();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(patch: Partial<AppSnapshot> = {}, session: SessionState = SESSION_OFF, children?: React.ReactNode) {
  main = installMain(createProject(patch), session);
  return openShow(children);
}
/** Joins as main reports it: the copy starts, the project arrives, then the show. */
async function join(patch: Partial<AppSnapshot> = {}) {
  const view = await open(patch);
  main.emit('state', copying);
  main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject(patch) });
  main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET }));
  return view;
}
const takeOver = () => main.emit('state', asHost(undefined, { epoch: 2 }));

describe('showing the host\'s show', () => {
  it('shows all of it and runs nothing', async () => {
    const view = await join({ triggerBindings: everyTrigger });
    main.emit('live', liveState({
      slide: live('one'), stageId: 'front', overlayMode: 'multiple', scheduleSuspended: true, audio: { ...playing('a'), muted: true },
      overlays: [{ overlayId: 'logo', state: 'live', startedAt: NOW + OFFSET, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: null }],
    }));
    main.emit('live', liveState({ slide: live('two'), stageId: 'front', contentVisible: false }));
    main.emit('live', liveState({ slide: live('one'), stageId: 'front', contentVisible: false, audio: { ...playing('a'), muted: true } }));
    await settle(1_000);
    const { show } = view;
    expect(show.slides.liveSlide?.id).toBe('one');
    expect(show.stage.currentStageId).toBe('front');
    expect(show.playback.layers.contentLayerVisible).toBe(false);
    expect(show.playback.audio).toMatchObject({ currentAudioAssetId: 'a', isPlaying: true, muted: true, volume: 0.5 });
    // Every trigger in the project would have put this image on.
    expect(show.playback.layers.mediaLayerAssetId).toBeNull();
    expect([events, main.sent, main.published]).toEqual([[], [], []]);
  });

  it('keeps showing the last state until the content the next one needs has arrived', async () => {
    const view = await join();
    main.emit('live', liveState({ slide: live('one') }));
    main.emit('live', liveState({ contentSeq: 3, slide: live('new') }));
    expect(view.show.slides.liveSlide?.id).toBe('one');
    main.emit('project', { epoch: 1, seq: 2, kind: 'patch', patch: createEmptyPatch(2) });
    expect(view.show.slides.liveSlide?.id).toBe('one');
    const added = { ...createProject().slides[0]!, id: 'new', order: 9 };
    main.emit('project', { epoch: 1, seq: 3, kind: 'patch', patch: { ...createEmptyPatch(3), upserts: { slides: [added] } } });
    expect(view.show.slides.liveSlide?.id).toBe('new');
  });

  it('shows runs, timers and overlays on this machine\'s clock', async () => {
    const view = await join();
    main.emit('live', liveState({
      timers: { five: { status: 'running', startedAtMs: NOW + OFFSET - 10_000, accumulatedMs: 0 } },
      overlays: [{ overlayId: 'logo', state: 'live', startedAt: NOW + OFFSET - 500, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: null }],
      automationRuns: [{
        runId: 'run', automationId: 'auto', startedAt: NOW + OFFSET, endedAt: null, outcome: null, paths: {},
        steps: { 'auto-wait': { status: 'running', endsAt: NOW + OFFSET + 10_000 } },
      }],
    }));
    expect(view.show.timers.readings.five?.seconds).toBe(50);
    expect(view.show.playback.layers.activeOverlays[0]?.startedAt).toBe(NOW - 500);
    expect(view.show.run).toMatchObject({ startedAt: NOW, steps: { 'auto-wait': { endsAt: NOW + 10_000 } } });
  });

  it('moves everything when the clock offset is measured again', async () => {
    const view = await join();
    main.emit('live', liveState({ timers: { five: { status: 'running', startedAtMs: NOW + OFFSET, accumulatedMs: 0 } } }));
    main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET + 5_000 }));
    expect(view.show.timers.runStates.five?.startedAtMs).toBe(NOW - 5_000);
  });

  it('counts to a time of day by the host\'s clock', async () => {
    const target = new Date(NOW + OFFSET + 120_000);
    const targetTime = [target.getHours(), target.getMinutes(), target.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':');
    const [first] = createProject().timers!;
    const view = await join({ timers: [{ ...first!, kind: 'countdown-to-time', targetTime }] });
    main.emit('live', liveState({ timers: { five: { status: 'running', startedAtMs: NOW + OFFSET, accumulatedMs: 0 } } }));
    expect(view.show.timers.readings.five?.seconds).toBeCloseTo(120, 0);
  });

  it('leaves clearing, ending and following media to the host', async () => {
    const schedule = {
      id: 'sync', kind: 'audio-sync' as const, enabled: true, itemRef: deck, audioAssetId: 'a',
      markers: [{ id: 'first', timeMs: 0, slideId: 'one' }, { id: 'second', timeMs: 5_000, slideId: 'two' }],
    };
    const view = await join({ playbackSchedules: [schedule] });
    main.emit('live', liveState({
      slide: live('one'), audio: { ...playing('a'), loop: false }, mediaAssetId: 'i',
      overlays: [{ overlayId: 'brief', state: 'live', startedAt: NOW + OFFSET, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: NOW + OFFSET + 2_000 }],
    }));
    await settle(4_000);
    endMedia(audioElement());
    main.emit('project', { epoch: 1, seq: 2, kind: 'patch', patch: { ...createEmptyPatch(2), deletes: { mediaAssets: ['i'] } } });
    await settle(1_000);
    expect(view.show.slides.liveSlide?.id).toBe('one');
    expect(view.show.playback.layers.activeOverlays).toHaveLength(1);
    expect(view.show.playback.layers.mediaLayerAssetId).toBe('i');
    expect(view.show.playback.audio).toMatchObject({ currentAudioAssetId: 'a', isPlaying: true });
    expect(events).toEqual([]);
  });
});

describe('overlays on a client', () => {
  const entry = { state: 'live' as const, startedAt: NOW + OFFSET, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: null };
  const framesIn = async (ms: number) => {
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    // In steps, so each frame is drawn before the next.
    for (let elapsed = 0; elapsed < ms; elapsed += 50) await settle(50);
    const { length } = frames.mock.calls;
    frames.mockRestore();
    return length;
  };

  it('stay on, at rest, when the host is gone past their auto-clear time', async () => {
    const view = await join();
    main.emit('live', liveState({ overlays: [{ ...entry, overlayId: 'brief', autoClearAt: NOW + OFFSET + 2_000 }] }));
    main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET, connection: 'reconnecting' }));
    expect(await framesIn(5_000)).toBe(0);
    expect(view.show.playback.layers.activeOverlayIds).toEqual(['brief']);
  });

  it.each([['entering', 1], ['exiting', 0]] as const)('finish %s and then rest', async (state, opacity) => {
    const overlays = createProject().overlays.map((overlay) => ({ ...overlay, animation: { kind: 'dissolve' as const, durationMs: 500 } }));
    const seen: number[] = [];
    function Opacity() {
      const [first] = useProgramOverlayPlayback().activeOverlays;
      if (first) seen.push(first.opacityMultiplier);
      return null;
    }
    await open({ overlays }, SESSION_OFF, <Opacity />);
    main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET }));
    main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject({ overlays }) });
    main.emit('live', liveState({ overlays: [{ ...entry, overlayId: 'logo', state, exitStartedAt: state === 'exiting' ? NOW + OFFSET : null }] }));
    expect(await framesIn(700)).toBeGreaterThan(5);
    expect(new Set(seen).size).toBeGreaterThan(5);
    expect(seen.at(-1)).toBe(opacity);
    expect(await framesIn(1_000)).toBe(0);
  });
});

describe('an overlay the host holds back until its picture is ready', () => {
  it('stays out of sight on a client until the host starts it', async () => {
    const overlays = createProject().overlays.map((overlay) => ({ ...overlay, animation: { kind: 'dissolve' as const, durationMs: 500 } }));
    let opacity: number | undefined;
    function Opacity() {
      opacity = useProgramOverlayPlayback().activeOverlays[0]?.opacityMultiplier;
      return null;
    }
    await open({ overlays }, SESSION_OFF, <Opacity />);
    main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET }));
    main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject({ overlays }) });
    const entry = { overlayId: 'logo', state: 'entering' as const, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: null };
    main.emit('live', liveState({ overlays: [{ ...entry, startedAt: NOW + OFFSET + 1_500 }] }));
    await settle(400);
    expect(opacity).toBe(0);
    main.emit('live', liveState({ overlays: [{ ...entry, startedAt: NOW + OFFSET + 400 }] }));
    for (let elapsed = 0; elapsed < 250; elapsed += 50) await settle(50);
    expect(opacity).toBeGreaterThan(0.3);
    expect(opacity).toBeLessThan(0.7);
  });
});

describe('sound', () => {
  const show = () => liveState({ slide: live('one'), audio: playing('a'), video: playing('v', 20) });

  it('is silent on a client that shows the host\'s mute and volume, and keeps time with it', async () => {
    const view = await join();
    main.emit('live', { ...show(), audio: { ...playing('a'), sampledAtMs: NOW + OFFSET - 3_000 } });
    await settle();
    expect([audioElement().muted, videoElement().muted]).toEqual([true, true]);
    expect([audioElement().paused, videoElement().paused]).toEqual([false, false]);
    expect(audioElement().currentTime).toBeCloseTo(13);
    expect(videoElement().currentTime).toBeCloseTo(20);
    expect(view.show.playback.audio).toMatchObject({ muted: false, volume: 0.5, isPlaying: true });
    expect(view.show.playback.video).toMatchObject({ muted: false, volume: 0.5, isPlaying: true });
  });

  it('comes on at takeover without a jump, a pause or a startup trigger', async () => {
    const view = await join({ triggerBindings: everyTrigger });
    main.emit('live', { ...show(), contentVisible: false });
    await settle();
    audioElement().currentTime = 12.5;
    const video = videoElement();
    events.length = 0;
    takeOver();
    expect([audioElement().muted, video.muted]).toEqual([false, false]);
    expect([audioElement().paused, audioElement().currentTime]).toEqual([false, 12.5]);
    expect(videoElement()).toBe(video);
    expect(main.published.at(-1)).toMatchObject({
      slide: live('one'), contentVisible: false, audio: { assetId: 'a', playing: true, positionSeconds: 12.5 }, video: { assetId: 'v', playing: true },
    });
    await settle(3_000);
    expect(view.show.slides.liveSlide?.id).toBe('one');
    expect(view.show.playback.layers).toMatchObject({ mediaLayerAssetId: null, contentLayerVisible: false });
    expect(events).toEqual([]);
  });

  it('stays muted at takeover when the host had muted it', async () => {
    await join();
    main.emit('live', liveState({ audio: { ...playing('a'), muted: true } }));
    await settle();
    takeOver();
    expect(audioElement().muted).toBe(true);
  });

  it.each(['a guest that heard it end', 'a guest that joins afterwards'])('shows %s where the host shows a track that ran out', async (guest) => {
    const host = await open();
    main.emit('state', asHost());
    await act(async () => {
      host.show.playback.audio.toggleLoop();
      host.show.playback.audio.armAudio('a');
      host.show.playback.video.toggleLoop();
      host.show.playback.video.armVideo('v');
    });
    await settle();
    for (const element of [audioElement(), videoElement()]) {
      element.currentTime = DURATION;
      act(() => { element.dispatchEvent(new Event('timeupdate')); });
      endMedia(element);
    }
    await settle(100);
    const shown = [host.show.playback.audio.currentTime, host.show.playback.video.currentTime];
    expect(shown).toEqual([0, DURATION]);
    const state = main.published.at(-1)!;
    host.unmount();
    resetStores();

    const view = await join();
    if (guest === 'a guest that heard it end') {
      main.emit('live', liveState({ audio: { ...playing('a', DURATION - 1), loop: false }, video: { ...playing('v', DURATION - 1), loop: false } }));
      await settle();
      for (const element of [audioElement(), videoElement()]) {
        element.currentTime = DURATION;
        endMedia(element);
      }
    }
    main.emit('live', { ...state, contentSeq: 1 });
    await settle();
    for (const element of [audioElement(), videoElement()]) act(() => { element.dispatchEvent(new Event('timeupdate')); });
    expect([view.show.playback.audio.currentTime, view.show.playback.video.currentTime]).toEqual(shown);
    expect([view.show.playback.audio.isPlaying, view.show.playback.video.isPlaying]).toEqual([false, false]);
  });

  it('stops a track that ran out before the takeover', async () => {
    const view = await join();
    main.emit('live', liveState({ audio: { ...playing('a', DURATION - 1), loop: false } }));
    await settle();
    endMedia(audioElement());
    expect(view.show.playback.audio.isPlaying).toBe(true);
    takeOver();
    await settle();
    expect(view.show.playback.audio.isPlaying).toBe(false);
  });
});

describe('taking over', () => {
  it('runs timers, overlays and automations from here on', async () => {
    const view = await join({ triggerBindings: everyTrigger });
    main.emit('live', liveState({
      slide: live('one'), timers: { five: { status: 'running', startedAtMs: NOW + OFFSET - 10_000, accumulatedMs: 0 } },
      overlays: [{ overlayId: 'brief', state: 'live', startedAt: NOW + OFFSET, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: NOW + OFFSET + 2_000 }],
    }));
    takeOver();
    expect(view.show.timers.readings.five?.seconds).toBe(50);
    expect(main.published.at(-1)!.timers.five?.startedAtMs).toBe(NOW - 10_000);
    await settle(3_000);
    expect(view.show.playback.layers.activeOverlays).toEqual([]);
    await act(async () => view.show.navigation.browseItem(deck));
    await act(async () => view.show.slides.activateSlide(1));
    expect(view.show.slides.liveSlide?.id).toBe('two');
    // The slide the old host left live still had its exit trigger.
    expect(view.show.playback.layers.mediaLayerAssetId).toBe('i');
  });

  it('takes over with the host’s selected clip when both transports are playing', async () => {
    const view = await join({ playbackSchedules: [
      { id: 'music', kind: 'audio-sync', enabled: true, itemRef: deck, audioAssetId: 'a',
        markers: [{ id: 'a1', timeMs: 0, slideId: 'one' }, { id: 'a2', timeMs: 20_000, slideId: 'two' }] },
      { id: 'film', kind: 'video-sync', enabled: true, itemRef: deck, videoAssetId: 'v',
        markers: [{ id: 'v1', timeMs: 0, slideId: 'one' }] },
    ] });
    const both = { slide: live('one'), audio: playing('a'), video: playing('v') };
    for (const activeSyncKind of ['audio-sync', 'video-sync', 'audio-sync'] as const) {
      main.emit('live', liveState({ ...both, activeSyncKind }));
      await settle();
      expect(view.show.schedules.activeSyncKind).toBe(activeSyncKind);
    }
    // The local decoder can still be waiting for video when control transfers.
    act(() => videoElement().pause());
    takeOver();
    await settle(500);
    expect(main.published.at(-1)?.activeSyncKind).toBe('audio-sync');
    audioElement().currentTime = 21;
    await settle(500);
    expect(view.show.slides.liveSlide?.id).toBe('two');
  });

  it.each([false, true])('carries on following media (suspended by an operator: %s)', async (scheduleSuspended) => {
    const view = await join({ playbackSchedules: [{
      id: 'sync', kind: 'audio-sync', enabled: true, itemRef: deck, audioAssetId: 'a',
      markers: [{ id: 'first', timeMs: 0, slideId: 'one' }, { id: 'second', timeMs: 20_000, slideId: 'two' }],
    }] });
    main.emit('live', liveState({ slide: live('one'), audio: playing('a'), scheduleSuspended }));
    await settle();
    takeOver();
    await settle(500);
    expect(view.show.schedules.syncSuspended).toBe(scheduleSuspended);
    expect([view.show.slides.liveSlide?.id, events]).toEqual(['one', []]);
    audioElement().currentTime = 21;
    await settle(500);
    expect(view.show.slides.liveSlide?.id).toBe(scheduleSuspended ? 'one' : 'two');
  });

  it('publishes again once its own numbering starts', async () => {
    await join();
    takeOver();
    await settle(100);
    main.emit('project', { epoch: 2, seq: 40, kind: 'reset', snapshot: createProject() });
    await settle(100);
    expect(main.published.at(-1)?.contentSeq).toBe(40);
  });
});

describe('joining, leaving and starting', () => {
  const putSomethingOn = (view: Awaited<ReturnType<typeof open>>) => act(async () => {
    view.show.navigation.browseItem(deck);
    view.show.playback.audio.armAudio('b');
    view.show.playback.layers.activateOverlay('logo');
    view.show.timers.start('ten');
    void view.show.automation.actions.runAutomation('auto');
  });
  const whatIsOn = ({ show }: Awaited<ReturnType<typeof open>>) => ({
    slide: show.slides.liveSlide?.id ?? null, audio: show.playback.audio.currentAudioAssetId, overlays: show.playback.layers.activeOverlays.length,
    timers: Object.keys(show.timers.runStates).length, run: show.run?.outcome ?? null,
  });
  const nothing = { slide: null, audio: null, overlays: 0, timers: 0, run: null };

  it('takes its own show down before the host\'s arrives, without firing its triggers', async () => {
    const view = await open({ triggerBindings: everyTrigger });
    await putSomethingOn(view);
    await act(async () => view.show.slides.activateSlide(0));
    await act(async () => view.show.playback.layers.clearLayer('media'));
    events.length = 0;
    main.emit('state', copying);
    expect(whatIsOn(view)).toEqual(nothing);
    await settle(20_000);
    expect(view.show.playback.layers.mediaLayerAssetId).toBeNull();
    expect(events).toEqual([]);
  });

  it.each([
    ['a client', () => undefined],
    ['a machine that took over', takeOver],
  ])('takes the show down when %s leaves', async (_who, before) => {
    const view = await join({ triggerBindings: everyTrigger });
    main.emit('live', liveState({ slide: live('one'), audio: playing('a') }));
    before();
    events.length = 0;
    main.emit('state', SESSION_OFF);
    expect(whatIsOn(view)).toEqual(nothing);
    await settle(100);
    expect(view.show.playback.layers.mediaLayerAssetId).toBeNull();
    expect(events).toEqual([]);
    // And it is this machine's own again.
    await act(async () => view.show.playback.audio.armAudio('b'));
    expect([view.show.playback.audio.currentAudioAssetId, audioElement().muted]).toEqual(['b', false]);
  });

  describe('this operator\'s own settings', () => {
    const settings = ({ show: { playback: { audio, video, layers } } }: Awaited<ReturnType<typeof open>>) => ({
      audio: [audio.muted, audio.volume, audio.loopEnabled], video: [video.muted, video.volume, video.loopEnabled], mode: layers.overlayMode,
    });
    const own = { audio: [true, 0.3, false], video: [true, 0.2, false], mode: 'multiple' };
    const hosts = { audio: [false, 0.5, true], video: [false, 0.5, true], mode: 'single' };
    async function setUp() {
      const view = await open();
      await act(async () => {
        const { audio, video, layers } = view.show.playback;
        for (const transport of [audio, video]) { transport.toggleMuted(); transport.toggleLoop(); }
        audio.setVolume(0.3);
        video.setVolume(0.2);
        layers.setOverlayMode('multiple');
      });
      expect(settings(view)).toEqual(own);
      return view;
    }
    function follow() {
      main.emit('state', copying);
      main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject() });
      main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET }));
      main.emit('live', liveState({ audio: playing('a'), video: playing('v') }));
    }

    it('survive a session, and the next one', async () => {
      const view = await setUp();
      for (let session = 0; session < 2; session += 1) {
        follow();
        expect(settings(view)).toEqual(hosts);
        main.emit('state', SESSION_OFF);
        expect(settings(view)).toEqual(own);
        expect(audioElement().muted).toBe(true);
        await settle(100);
      }
    });

    it('survive a join that never finished', async () => {
      const view = await setUp();
      main.emit('state', copying);
      main.emit('state', SESSION_OFF);
      await settle();
      expect(settings(view)).toEqual(own);
    });

    it('stay out of a show taken over, however often it changes hands, until that session ends', async () => {
      const view = await setUp();
      follow();
      takeOver();
      expect(settings(view)).toEqual(hosts);
      await act(async () => view.show.playback.audio.setVolume(0.9));
      main.emit('state', asClient(undefined, { epoch: 3 }));
      main.emit('state', asHost(undefined, { epoch: 4 }));
      main.emit('state', SESSION_OFF);
      expect(settings(view)).toEqual(own);
    });
  });

  describe('until this machine\'s own project is back', () => {
    const schedule = {
      id: 'sync', kind: 'audio-sync' as const, enabled: true, itemRef: deck, audioAssetId: 'a',
      markers: [{ id: 'first', timeMs: 0, slideId: 'one' }],
    };
    const hosted = { triggerBindings: everyTrigger, playbackSchedules: [schedule] };

    it.each([['a client', () => undefined], ['a machine that took over', takeOver]])('%s runs nothing from the host\'s', async (_who, before) => {
      const view = await open();
      const own = createProject();
      let finish!: () => void;
      main.load = () => new Promise((resolve) => { finish = () => resolve(own); });
      main.emit('state', copying);
      main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject(hosted) });
      main.emit('state', asClient(undefined, { clockOffsetMs: OFFSET }));
      main.emit('live', liveState({ slide: live('one'), audio: { ...playing('a'), loop: false } }));
      before();
      await act(async () => view.show.navigation.browseItem(deck));
      events.length = 0;
      main.emit('state', SESSION_OFF);
      await settle(1_000);
      expect(view.show.schedules.schedules).toHaveLength(1);

      // The network list may change meanwhile. That is not the end of leaving.
      main.emit('state', { phase: 'off', listings: [], people: [], invites: [], lastEnd: null, keptCopy: null });
      await act(async () => {
        view.show.playback.audio.armAudio('a');
        view.show.slides.activateSlide(0);
        void view.show.automation.actions.runAutomation('auto');
        dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: 'one' });
      });
      endMedia(audioElement());
      await settle(1_000);
      expect(whatIsOn(view)).toEqual(nothing);
      expect(view.show.playback.layers.mediaLayerAssetId).toBeNull();
      expect(new Set(view.notices)).toEqual(new Set(['Leaving the session']));

      finish();
      await settle(100);
      expect(view.show.schedules.schedules).toEqual([]);
      expect(whatIsOn(view)).toEqual(nothing);
      await act(async () => view.show.slides.activateSlide(0));
      expect(view.show.slides.liveSlide?.id).toBe('one');
      expect(view.show.playback.layers.mediaLayerAssetId).toBeNull();
    });

    it('a new session can be joined before it is', async () => {
      const view = await join();
      let finish!: () => void;
      main.load = () => new Promise((resolve) => { finish = () => resolve(createProject()); });
      main.emit('state', SESSION_OFF);
      await settle(100);
      main.emit('state', copying);
      main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject() });
      main.emit('state', asClient());
      main.emit('live', liveState({ slide: live('two') }));
      expect(view.show.slides.liveSlide?.id).toBe('two');
      await act(async () => view.show.playback.audio.armAudio('a'));
      expect(main.sent).toHaveLength(1);
      finish();
      await settle(100);
      expect(followsHost()).toBe(true);
      expect(view.show.slides.liveSlide?.id).toBe('two');
    });

    it('frees the controls when it cannot be read', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const view = await join();
      main.load = async () => { throw new Error('unreadable'); };
      main.emit('state', SESSION_OFF);
      await settle(100);
      expect(followsHost()).toBe(false);
      expect(view.show.slides.liveSlide).toBeNull();
    });
  });

  it('leaves the show running when the machine that started the session ends it', async () => {
    const view = await open();
    await putSomethingOn(view);
    main.emit('state', asHost());
    main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject() });
    const before = whatIsOn(view);
    expect(before).toMatchObject({ audio: 'b', overlays: 1, timers: 1 });
    main.emit('state', SESSION_OFF);
    expect(whatIsOn(view)).toEqual(before);
  });

  it('fires startup triggers when the app starts, never when a window reloads during a session', async () => {
    const overlaysAtStartup = async (session: SessionState) => {
      const view = await open({ triggerBindings: [binding('startup', 'app.startup', null, 'show-logo')] }, session);
      await settle(100);
      const { length } = view.show.playback.layers.activeOverlays;
      view.unmount();
      resetStores();
      return length;
    };
    expect(await overlaysAtStartup(SESSION_OFF)).toBe(1);
    expect(await overlaysAtStartup(asHost())).toBe(0);
    expect(await overlaysAtStartup(asClient())).toBe(0);
  });

  it('shows the host\'s state again after a reload, once the project has loaded', async () => {
    const view = await open({}, asClient());
    main.emit('live', liveState({ contentSeq: 12, slide: live('two') }));
    expect(view.show.slides.liveSlide?.id).toBe('two');
  });
});

describe('when the host\'s window reloads', () => {
  const at = (transport: ReturnType<typeof playing>) => ({ ...transport, sampledAtMs: NOW });
  const show = () => liveState({
    contentSeq: 7, slide: live('two'), contentVisible: false, stageId: 'front', scheduleSuspended: true,
    audio: at(playing('a')), video: { ...at(playing('v', 20)), playing: false },
    timers: { five: { status: 'running', startedAtMs: NOW - 10_000, accumulatedMs: 0 } },
    overlays: [{ overlayId: 'logo', state: 'live', startedAt: NOW - 500, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0, autoClearAt: null }],
  });
  async function reload({ held = show() as ReturnType<typeof show> | null, session = asHost() as SessionState, children = undefined as React.ReactNode } = {}) {
    main = installMain(createProject({ triggerBindings: everyTrigger, playbackSchedules: [{
      id: 'sync', kind: 'audio-sync', enabled: true, itemRef: deck, audioAssetId: 'a',
      markers: [{ id: 'first', timeMs: 0, slideId: 'one' }, { id: 'second', timeMs: 5_000, slideId: 'two' }, { id: 'third', timeMs: 30_000, slideId: 'three' }],
    }] }), session);
    main.live = held;
    return openShow(children, { audioLoaded: false });
  }

  it.each([['', false, true], [', following media', false, false], [', with crash recovery', true, true]] as const)('carries on from what main holds%s', async (_with, crash, scheduleSuspended) => {
    recovery.request.mockResolvedValue({ recovered: crash, liveState: crash ? { itemRef: deck, playlistEntryId: null, slideId: 'two' } : null });
    const view = await reload({ held: { ...show(), scheduleSuspended }, children: <CrashRecoveryBridge /> });
    await settle(3_000);
    loadMedia(audioElement());
    await settle(100);
    const { show: { playback, slides, stage, timers, schedules } } = view;
    expect(slides.liveSlide?.id).toBe('two');
    expect(playback.layers).toMatchObject({ contentLayerVisible: false, activeOverlayIds: ['logo'], mediaLayerAssetId: null });
    expect([stage.currentStageId, schedules.syncSuspended, timers.runStates.five?.startedAtMs]).toEqual(['front', scheduleSuspended, NOW - 10_000]);
    expect(playback.audio).toMatchObject({ currentAudioAssetId: 'a', isPlaying: true, volume: 0.5 });
    expect([audioElement().paused, audioElement().muted]).toEqual([false, false]);
    // As far on as it would be had the window never reloaded.
    expect(audioElement().currentTime).toBeCloseTo(13);
    expect([videoElement().paused, videoElement().currentTime]).toEqual([true, 20]);
    expect([events, view.notices, followsHost()]).toEqual([[], [], false]);
    for (const state of main.published) {
      expect(state).toMatchObject({ slide: live('two'), audio: { assetId: 'a', playing: true }, overlays: [{ overlayId: 'logo' }] });
      expect(state.audio.positionSeconds + (Date.now() - state.audio.sampledAtMs) / 1_000).toBeCloseTo(13.1, 0);
    }
    expect(main.published.length).toBeGreaterThan(0);
  });

  it('waits for the project, and lets nothing in before it is back', async () => {
    main = installMain(createProject(), asHost());
    main.live = show();
    let finish!: () => void;
    main.load = () => new Promise((resolve) => { finish = () => resolve(createProject()); });
    const view = await openShow();
    await act(async () => view.show.playback.layers.setOverlayMode('multiple'));
    main.emit('perform', { requestId: 'early', memberId: 'ben', receivedAtMs: Date.now(), kind: 'live', intent: { type: 'overlay.clearAll' } });
    await settle(6_000);
    expect(main.published).toEqual([]);
    expect(view.notices).toEqual(['Restoring the show']);
    expect(main.performed).toEqual([{ requestId: 'early', result: { ok: false, reason: 'The host is busy. Try again' } }]);
    finish();
    await settle(100);
    expect(view.show.playback.layers.activeOverlayIds).toEqual(['logo']);
    expect(main.published[0]).toMatchObject({ slide: live('two'), overlayMode: 'single' });
    await act(async () => view.show.playback.layers.setOverlayMode('multiple'));
    expect(view.show.playback.layers.overlayMode).toBe('multiple');
  });

  it('waits for main to repeat the show when a state change is heard first', async () => {
    main = installMain(createProject(), asHost());
    const answers: (() => void)[] = [];
    vi.stubGlobal('castApi', new Proxy((globalThis as unknown as { castApi: object }).castApi, {
      get: (target, key) => (key === 'sessionGetState'
        ? () => new Promise<SessionState>((resolve) => { answers.push(() => resolve(main.session)); })
        : Reflect.get(target, key) as unknown),
    }));
    const view = await openShow();
    main.emit('state', asHost());
    await settle(6_000);
    expect(main.published).toEqual([]);
    main.emit('live', show());
    await act(async () => { for (const reply of answers) reply(); });
    await settle(100);
    expect(view.show.slides.liveSlide?.id).toBe('two');
    expect(main.published[0]?.slide?.slideId).toBe('two');
  });

  it('is not put back again when main repeats itself later', async () => {
    const view = await reload();
    await act(async () => view.show.playback.layers.clearOverlay('logo'));
    main.emit('live', show());
    main.emit('state', asHost(['show']));
    expect(view.show.playback.layers.activeOverlayIds).toEqual([]);
  });

  it('leaves the operator\'s own pause and seek alone when the file loads', async () => {
    const view = await reload();
    await act(async () => { view.show.playback.audio.pause(); view.show.playback.audio.seekTo(40); });
    loadMedia(audioElement());
    await settle();
    expect([audioElement().paused, audioElement().currentTime]).toEqual([true, 40]);
  });

  it('stops a track that ran out meanwhile', async () => {
    const view = await reload({ held: liveState({ audio: { ...at(playing('a', DURATION - 1)), loop: false } }) });
    await settle(3_000);
    loadMedia(audioElement());
    await settle();
    expect(view.show.playback.audio.isPlaying).toBe(false);
  });

  it('takes the show down at the end only if the show was taken over', async () => {
    for (const [epoch, slideId] of [[2, null], [1, 'two']] as const) {
      const view = await reload({ session: asHost(undefined, { epoch }) });
      main.emit('state', SESSION_OFF);
      expect(view.show.slides.liveSlide?.id ?? null).toBe(slideId);
      await settle(100);
      view.unmount();
      resetStores();
    }
  });

  it('publishes as usual when main holds nothing yet', async () => {
    await reload({ held: null });
    await settle(100);
    expect([main.published.at(-1)?.slide, followsHost()]).toEqual([null, false]);
  });
});

describe('after a crash', () => {
  const crashed = { recovered: true, liveState: { itemRef: deck, playlistEntryId: null, slideId: 'two' } };

  it('holds the host\'s blank state back until its slide is restored', async () => {
    let finish!: (info: RecoveryInfo) => void;
    recovery.request.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = await open({}, asHost(), <CrashRecoveryBridge />);
    await settle(6_000);
    expect(main.published).toEqual([]);
    await act(async () => finish(crashed));
    await settle(100);
    expect(view.show.slides.liveSlide?.id).toBe('two');
    expect(main.published[0]?.slide?.slideId).toBe('two');
  });

  it('leaves restoring to the host on a client', async () => {
    recovery.request.mockResolvedValue(crashed);
    const view = await open({}, asClient(), <CrashRecoveryBridge />);
    await settle(100);
    expect(view.show.slides.liveSlide).toBeNull();
    takeOver();
    await settle(100);
    expect(view.show.slides.liveSlide).toBeNull();
  });
});

describe('Stream actions', () => {
  const ask = async () => {
    main.emit('perform', { requestId: 'stream', memberId: 'ana', receivedAtMs: NOW - 1_000, kind: 'stream', command: { type: 'take' } });
    await settle();
    return main.performed.at(-1);
  };

  it('go to the registered studio, and say so when there is none', async () => {
    await open();
    main.emit('state', asHost());
    expect(await ask()).toEqual({ requestId: 'stream', result: { ok: false, reason: 'Stream is not ready on the host' } });
    const run = vi.fn(async () => ({ ok: true as const }));
    const unregister = registerStreamPerformer(run);
    expect(await ask()).toEqual({ requestId: 'stream', result: { ok: true } });
    expect(run).toHaveBeenCalledWith({ type: 'take' }, 'ana', NOW - 1_000);
    unregister();
  });

  it('are refused by a machine that is no longer the host', async () => {
    await join();
    expect((await ask())?.result).toEqual({ ok: false, reason: 'This machine is no longer the host' });
  });
});
