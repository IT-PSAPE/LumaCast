// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type RemoteChannelId, type RemoteStudioChannel } from '@lumacast/stream-model';
import { createRemoteCommandRunner } from '../../../packages/stream-studio/src/remote/remote-studio-commands';
import { buildRemoteStudioState } from '../../../packages/stream-studio/src/remote/remote-studio-state';
import { scrubText } from '../../../packages/stream-studio/src/remote/scrub-text';
import type { RemoteStudioSourceValue } from '../../../packages/stream-studio/src/remote/remote-studio-source';

const KEY = 'abcd-efgh-secret-key';

function createStudio() {
  const project = createDefaultProject('darwin');
  project.scenes.push({ ...project.scenes[0]!, id: 'two', name: 'Two' });
  const program = { programSceneId: project.liveSceneId, canTransition: () => true };
  const transitionToScene = vi.fn((id: string) => { program.programSceneId = id; });
  const settings = createDefaultStreamServiceSettings();
  settings.streamKey = KEY;
  const active = new Set<string>();
  const recording = {
    recordingStartedAt: null as number | null, recordingPausedAt: null as number | null, recordingAccumulatedPauseMs: 0, recordingFinalizing: false, recordingError: null as string | null,
    isActive: () => recording.recordingStartedAt !== null,
    startRecording: vi.fn(async () => { recording.recordingStartedAt = 1000; }), stopRecording: vi.fn(() => { recording.recordingStartedAt = null; }), resumeRecording: vi.fn(),
  };
  const replayBuffer = {
    replayBufferStartedAt: null as number | null, replayBufferError: null as string | null, canSaveReplay: false,
    isActive: () => replayBuffer.replayBufferStartedAt !== null,
    startReplayBuffer: vi.fn(async () => { replayBuffer.replayBufferStartedAt = 2000; }), stopReplayBuffer: vi.fn(), saveReplay: vi.fn(async () => undefined),
  };
  const streaming = {
    streamServiceSettings: settings, streamServiceSettingsLoaded: true, outputStatuses: {} as Record<string, unknown>, outputStartedAt: {} as Record<string, number>,
    isOutputActive: (id: string) => active.has(id), goLiveForService: vi.fn((id: string) => { active.add(id); }), stopStreaming: vi.fn((id: string) => { active.delete(id); }),
    startSelectedDestinations: vi.fn(),
  };
  const ndi = {
    sending: false, starting: false, studioOwnsSender: false, sendOwner: null as symbol | null, sendError: null as string | null,
    startSending: vi.fn(async () => { ndi.studioOwnsSender = true; ndi.starting = true; }), stopSending: vi.fn(async () => undefined),
  };
  const studio = {
    api: { platform: 'darwin' }, platform: 'darwin', working: false, ndiAvailable: true, defaultNdiName: 'LumaCast Program', runInternal: (run: () => unknown) => run(),
    actions: { hasProviderOperations: vi.fn(() => false) },
    runtime: { project, allSources: [], activeScene: project.scenes[0], liveScene: project.scenes[0] },
    features: {
      recording, replayBuffer, streaming, ndi,
      scenes: { transition: null, transitionType: 'Fade', transitionColor: '#000000', transitionMs: 300, transitionToScene }, program,
    },
  };
  const source = studio as unknown as RemoteStudioSourceValue;
  const run = createRemoteCommandRunner({ current: () => source, settle: async () => undefined });
  return {
    studio, source, transitionToScene, recording, replayBuffer, streaming, ndi, run,
    channel: (id: RemoteChannelId): RemoteStudioChannel => buildRemoteStudioState(source).channels.find((channel) => channel.id === id)!,
  };
}

beforeEach(() => { window.localStorage.clear(); });

describe('channel commands', () => {
  it('starts and stops every output through its own service, never through the dialog on the host', async () => {
    const { run, streaming, recording, replayBuffer, ndi } = createStudio();
    for (const channelId of ['youtube', 'recording', 'replay', 'ndi'] as const) expect(await run({ type: 'startChannel', channelId })).toEqual({ ok: true });
    expect(streaming.goLiveForService).toHaveBeenCalledExactlyOnceWith('youtube');
    expect(ndi.startSending).toHaveBeenCalledExactlyOnceWith('LumaCast Program', 1);
    expect(recording.startRecording).toHaveBeenCalledOnce();
    // Already on: nothing starts twice.
    for (const channelId of ['youtube', 'recording', 'replay', 'ndi'] as const) expect(await run({ type: 'startChannel', channelId })).toEqual({ ok: true });
    expect(streaming.goLiveForService).toHaveBeenCalledOnce();
    expect(replayBuffer.startReplayBuffer).toHaveBeenCalledOnce();
    for (const channelId of ['youtube', 'recording', 'replay', 'ndi'] as const) expect(await run({ type: 'stopChannel', channelId })).toEqual({ ok: true });
    expect(streaming.stopStreaming).toHaveBeenCalledWith('youtube');
    expect(recording.stopRecording).toHaveBeenCalledOnce();
    expect(replayBuffer.stopReplayBuffer).toHaveBeenCalledOnce();
    expect(ndi.stopSending).toHaveBeenCalledOnce();
    expect(streaming.startSelectedDestinations).not.toHaveBeenCalled();
  });

  it('says why an output cannot start, without its key', async () => {
    const { run, studio, streaming, recording, ndi } = createStudio();
    expect(await run({ type: 'startChannel', channelId: 'zoom' })).toEqual({ ok: false, reason: 'Zoom has to be set up on the host first' });
    streaming.goLiveForService.mockImplementation(() => { streaming.outputStatuses.youtube = { state: 'error', message: `rtmp://a.example.com/live/${KEY} refused ${KEY}` }; });
    const failed = await run({ type: 'startChannel', channelId: 'youtube' });
    expect(failed).toEqual({ ok: false, reason: '… refused …' });
    recording.startRecording.mockRejectedValueOnce(new Error('Could not write /Users/someone/Movies/My Clips/a.mp4'));
    expect(await run({ type: 'startChannel', channelId: 'recording' })).toEqual({ ok: false, reason: 'Could not write …' });
    ndi.sendOwner = Symbol('other');
    expect(await run({ type: 'startChannel', channelId: 'ndi' })).toEqual({ ok: false, reason: 'NDI is in use by another output on the host' });
    studio.working = true;
    expect(await run({ type: 'startChannel', channelId: 'replay' })).toEqual({ ok: false, reason: 'The host is still busy with the last action' });
  });

  it('saves a replay only when there is one', async () => {
    const { run, replayBuffer } = createStudio();
    expect(await run({ type: 'saveReplay' })).toEqual({ ok: false, reason: 'Start the replay buffer first' });
    replayBuffer.replayBufferStartedAt = 1;
    expect(await run({ type: 'saveReplay' })).toEqual({ ok: false, reason: 'There is nothing to save yet' });
    replayBuffer.canSaveReplay = true;
    expect(await run({ type: 'saveReplay' })).toEqual({ ok: true });
    expect(replayBuffer.saveReplay).toHaveBeenCalledOnce();
  });
});

describe('commands that have to wait', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** A save that ends when told to, with a scene to change meanwhile. */
  function createSlowSave() {
    const all = createStudio();
    let finish!: () => void;
    all.replayBuffer.replayBufferStartedAt = 1;
    all.replayBuffer.canSaveReplay = true;
    all.replayBuffer.saveReplay.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined); }));
    return { ...all, finish: () => finish() };
  }
  const settled = async <T,>(promise: Promise<T>) => { let value: T | 'waiting' = 'waiting'; void promise.then((next) => { value = next; }); await vi.advanceTimersByTimeAsync(0); return value; };

  it('changes the scene while a replay is still being saved', async () => {
    const { run, transitionToScene, finish } = createSlowSave();
    const save = run({ type: 'saveReplay' });
    expect(await settled(run({ type: 'transition', sceneId: 'two' }))).toEqual({ ok: true });
    expect(transitionToScene).toHaveBeenCalledExactlyOnceWith('two');
    expect(await settled(save)).toBe('waiting');
    finish();
    expect(await save).toEqual({ ok: true });
  });

  it('never runs a command whose sender lost the role while it waited', async () => {
    const { run, replayBuffer, finish } = createSlowSave();
    let owner = 'guest';
    const refusal = () => owner === 'guest' ? null : 'Sam controls Stream';
    const save = run({ type: 'saveReplay' }, { refusal });
    const stop = run({ type: 'stopChannel', channelId: 'replay' }, { refusal });
    await vi.advanceTimersByTimeAsync(1000);
    owner = 'host';
    finish();
    expect(await save).toEqual({ ok: true });
    expect(await stop).toEqual({ ok: false, reason: 'Sam controls Stream' });
    expect(replayBuffer.stopReplayBuffer).not.toHaveBeenCalled();
  });

  it('answers before the session gives up, and never runs what it answered for', async () => {
    const { run, replayBuffer, finish } = createSlowSave();
    const save = run({ type: 'saveReplay' });
    const stop = run({ type: 'stopChannel', channelId: 'replay' });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(await settled(save)).toEqual({ ok: false, reason: 'The host is still saving the replay' });
    expect(await settled(stop)).toEqual({ ok: false, reason: 'The host is still busy with the last action' });
    await vi.advanceTimersByTimeAsync(10_000);
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(replayBuffer.stopReplayBuffer).not.toHaveBeenCalled();
    // The late save is over, so the same outputs answer again.
    expect(await settled(run({ type: 'stopChannel', channelId: 'replay' }))).toEqual({ ok: true });
  });

  it('refuses a command that reached this window too late', async () => {
    const { run, transitionToScene } = createStudio();
    expect(await settled(run({ type: 'transition', sceneId: 'two' }, { receivedAtMs: Date.now() - 6_000 }))).toMatchObject({ ok: false });
    expect(transitionToScene).not.toHaveBeenCalled();
  });

  it('refuses a scene command too when a frozen window lets it wait past its time', async () => {
    const { source, transitionToScene } = createStudio();
    let render!: () => void;
    const run = createRemoteCommandRunner({ current: () => source, settle: () => new Promise((resolve) => { render = resolve; }) });
    const late = run({ type: 'transition', sceneId: 'two' });
    await vi.advanceTimersByTimeAsync(0);
    // The clock moved on but no timer has had a chance to fire.
    vi.setSystemTime(Date.now() + 6_000);
    render();
    expect(await settled(late)).toMatchObject({ ok: false });
    expect(transitionToScene).not.toHaveBeenCalled();
  });

  it('keeps the order of what belongs together', async () => {
    const { run, recording, streaming, transitionToScene } = createStudio();
    const order: string[] = [];
    let started!: () => void;
    recording.startRecording.mockImplementation(() => { order.push('start'); return new Promise<void>((resolve) => { started = () => { recording.recordingStartedAt = 1; resolve(); }; }); });
    recording.stopRecording.mockImplementation(() => { order.push('stop'); });
    transitionToScene.mockImplementation((id) => { order.push(id); });
    streaming.goLiveForService.mockImplementation(() => { order.push('live'); });
    void run({ type: 'transition', sceneId: 'two' });
    void run({ type: 'startChannel', channelId: 'youtube' });
    void run({ type: 'startChannel', channelId: 'recording' });
    void run({ type: 'stopChannel', channelId: 'recording' });
    await vi.advanceTimersByTimeAsync(500);
    // The scene is up before the stream that shows it, and a recording is not stopped before it has started.
    expect(order).toEqual(['two', 'live', 'start']);
    started();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['two', 'live', 'start', 'stop']);
  });

  it('starts recording and replay one after the other, as both hold the same studio', async () => {
    const { run, recording, replayBuffer } = createStudio();
    let started!: () => void;
    recording.startRecording.mockImplementation(() => new Promise<void>((resolve) => { started = () => { recording.recordingStartedAt = 1; resolve(); }; }));
    const both = Promise.all([run({ type: 'startChannel', channelId: 'recording' }), run({ type: 'startChannel', channelId: 'replay' })]);
    await vi.advanceTimersByTimeAsync(10);
    expect(replayBuffer.startReplayBuffer).not.toHaveBeenCalled();
    started();
    expect(await both).toEqual([{ ok: true }, { ok: true }]);
  });
});

describe('channel states', () => {
  it('reads recording, replay, NDI and streams', () => {
    const { channel, recording, replayBuffer, ndi, streaming } = createStudio();
    expect(channel('recording')).toMatchObject({ state: 'off', startedAtMs: null });
    Object.assign(recording, { recordingStartedAt: 1000, recordingAccumulatedPauseMs: 500 });
    expect(channel('recording')).toMatchObject({ state: 'on', startedAtMs: 1500 });
    recording.recordingPausedAt = 4000;
    expect(channel('recording')).toMatchObject({ state: 'paused', startedAtMs: null });
    recording.recordingFinalizing = true;
    expect(channel('recording')).toMatchObject({ state: 'off', canStart: false, message: 'Saving recording' });
    replayBuffer.replayBufferStartedAt = 7;
    expect(channel('replay')).toMatchObject({ state: 'on', startedAtMs: 7, canSave: false });
    ndi.sendOwner = Symbol('other');
    expect(channel('ndi')).toMatchObject({ state: 'off', canStart: false });
    Object.assign(streaming, { outputStatuses: { youtube: { state: 'live' } }, outputStartedAt: { youtube: 9 } });
    expect(channel('youtube')).toMatchObject({ state: 'on', startedAtMs: 9, canStart: true });
    expect(channel('custom').canStart).toBe(false);
  });
});

it('scrubs addresses and paths but leaves ordinary words', () => {
  expect(scrubText('Open C:\\Users\\Some One\\clip.mp4 now', [])).toBe('Open … now');
  expect(scrubText('See https://example.com/a?b=c.', [])).not.toContain('example.com');
  expect(scrubText('Intro 1/2 and/or 16:9', [])).toBe('Intro 1/2 and/or 16:9');
});
