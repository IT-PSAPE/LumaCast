// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultProject, createDefaultStreamServiceSettings, parseRemoteStudioState,
  type RemoteStudioCommand, type RemoteStudioState, type StreamAPI, type StreamProject, type StreamWorkspace,
} from '@lumacast/stream-model';
import { StreamStudioProvider } from '../../../packages/stream-studio/src/application/stream-studio-provider';
import { useStreamStudio } from '../../../packages/stream-studio/src/application/stream-studio-context';
import { useWorkbenchContext, type WorkbenchContextValue } from '../../../packages/stream-studio/src/application/workbench-context';
import { RemoteStudioBridge } from '../../../packages/stream-studio/src/remote/remote-studio-bridge';
import type { RemoteCommandResult } from '../../../packages/stream-studio/src/remote/remote-studio-commands';
import { StudioControl, type StudioLiveState } from '../../../packages/stream-studio/src/remote/studio-control';
import type { RemoteStudioFrame } from '../../../packages/stream-studio/src/remote/remote-studio-pictures';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';

const drawn = vi.hoisted(() => ({ onTransitionEnd: null as null | (() => void), rates: [] as unknown[] }));
vi.mock('../../../packages/stream-studio/src/canvas/canvas-composition', async () => {
  const { createElement } = await import('react');
  return { CanvasComposition: ({ ref, maxFrameRate, onTransitionEnd }: { ref: React.Ref<HTMLCanvasElement>; maxFrameRate?: number; onTransitionEnd?: () => void }) => {
    if (onTransitionEnd) drawn.onTransitionEnd = onTransitionEnd;
    drawn.rates.push(maxFrameRate);
    return createElement('canvas', { ref, width: 1920, height: 1080 });
  } };
});
vi.mock('../../../packages/stream-studio/src/audio/audio-mixer', () => ({ AudioMixerEngine: class {} }));
vi.mock('../../../packages/stream-studio/src/application/app-dialogs', () => ({ AppDialogs: () => null }));

const KEY = 'abcd-efgh-secret-key';
const SERVER = 'rtmp://ingest.example.com/live';
const SECRETS = [KEY, SERVER, 'ingest.example.com', 'camera-device-0123456789', 'https://private.example.com/page?token=1', '/Users/someone/Movies/My Clips/intro.mp4', 'someone', 'broadcast-id-42'];

const hotkey = { press: null as null | ((action: string) => void) };
let sizes: Array<[number, number]> = [];
beforeEach(() => {
  vi.useFakeTimers();
  drawn.rates = [];
  sizes = [];
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: Object.assign(new EventTarget(), { enumerateDevices: () => Promise.resolve([]) }) });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done) {
    sizes.push([this.width, this.height]);
    done({ size: 3, arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) } as Blob);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); Reflect.deleteProperty(navigator, 'mediaDevices'); });

function studioApi(project: StreamProject): StreamAPI {
  const workspace = {
    activeCollectionId: 'c', collections: [{ id: 'c', name: 'C' }], activeProfileId: 'p', profiles: [{ id: 'p', name: 'P' }], project,
  } as unknown as StreamWorkspace;
  const settings = { ...createDefaultStreamServiceSettings(), service: 'custom', customServer: SERVER, streamKey: KEY, streamKeyDestination: `custom:${SERVER}`, streamKeys: { [`custom:${SERVER}`]: KEY } };
  settings.youtube.broadcastId = 'broadcast-id-42';
  const known: Record<string, unknown> = {
    platform: 'darwin', ndi: undefined,
    onGlobalHotkey: (listener: (action: string) => void) => { hotkey.press = listener; return () => undefined; },
    loadProject: () => Promise.resolve(workspace),
    loadStreamServiceSettings: () => Promise.resolve(settings),
  };
  return new Proxy(known, {
    get: (target, key) => key in target ? target[key as string]
      : typeof key === 'string' && key.startsWith('on') ? () => () => undefined : () => new Promise(() => undefined),
  }) as unknown as StreamAPI;
}

function createProject(studioMode: boolean): StreamProject {
  const project = createDefaultProject('darwin');
  const [first] = project.scenes;
  const output = project.output;
  const camera = createSource('camera', output, 'Camera /Users/someone/Movies/My Clips/intro.mp4', { deviceId: 'camera-device-0123456789' } as never);
  const page = createSource('browser', output, 'https://private.example.com/page?token=1', { url: 'https://private.example.com/page?token=1' } as never);
  const title = createSource('text', output, 'Title');
  const mic = createSource('microphone', output, 'Mic', { deviceId: 'camera-device-0123456789' } as never);
  first!.name = 'One';
  first!.sources = [title, page, camera, mic];
  project.scenes = [first!, { ...first!, id: 'two', name: 'Two', sources: [createSource('text', output, 'Second')] }, { ...first!, id: 'three', name: 'Three', sources: [] }];
  project.studioMode = studioMode;
  project.activeSceneId = first!.id;
  project.liveSceneId = first!.id;
  return project;
}

async function mount({ studioMode = true, lockedReason = null as string | null, watched = false } = {}) {
  const project = createProject(studioMode);
  const api = studioApi(project);
  const states: Array<RemoteStudioState | null> = [];
  const frames: RemoteStudioFrame[] = [];
  const live: Array<StudioLiveState | null> = [];
  let perform: ((command: unknown) => Promise<RemoteCommandResult>) | null = null;
  let context!: WorkbenchContextValue;
  function Probe() { context = useWorkbenchContext(); return null; }
  function Shell() { return useStreamStudio().ready ? <Probe /> : null; }
  const tree = (next: { lockedReason: string | null; watched: boolean }) => (
    <StreamStudioProvider api={api} lockedReason={next.lockedReason}>
      <Shell />
      <RemoteStudioBridge watched={next.watched} onState={(state) => states.push(state)} onFrame={(frame) => frames.push(frame)} />
      <StudioControl onRunner={(run) => { perform = run; }} onLive={(state) => live.push(state)} />
    </StreamStudioProvider>
  );
  const view = render(tree({ lockedReason, watched }));
  // One `act` per step: effects, which the bridge waits for, run only when an `act` ends.
  const advance = async (ms: number) => {
    for (let left = ms; left > 0; left -= 10) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(10, left)); });
  };
  await advance(500);
  return {
    first: project.scenes[0]!.id, sources: project.scenes[0]!.sources, states, frames, live, advance, view, runner: () => perform,
    context: () => context,
    last: () => states.at(-1)!,
    update: (next: { lockedReason: string | null; watched: boolean }) => view.rerender(tree(next)),
    send: async (...commands: RemoteStudioCommand[]) => {
      let results: RemoteCommandResult[] = [];
      void Promise.all(commands.map((command) => perform!(command))).then((done) => { results = done; });
      for (let step = 0; step < 100 && results.length === 0; step += 1) await advance(10);
      await advance(100);
      return results;
    },
  };
}

describe('published state', () => {
  it('is complete, valid and carries no key, URL, device id or path', async () => {
    const studio = await mount();
    const state = studio.last();
    expect(parseRemoteStudioState(state)).not.toBeNull();
    expect(state).toMatchObject({ studioMode: true, previewSceneId: studio.first, programSceneId: studio.first, canTransition: expect.any(Boolean) });
    expect(state.scenes.map(({ name }) => name)).toEqual(['One', 'Two', 'Three']);
    // Front source first, as the source list shows them.
    expect(state.scenes[0]!.sources.map(({ kind }) => kind)).toEqual(['microphone', 'camera', 'browser', 'text']);
    expect(state.mixer.map(({ name }) => name)).toContain('Mic');
    expect(state.channels.find(({ id }) => id === 'youtube')).toMatchObject({ state: 'off', canStart: true });
    const text = JSON.stringify(state);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/:\/\//);
  });

  it('gathers a burst into one update with a higher revision, and says when the studio goes away', async () => {
    const studio = await mount();
    const before = studio.states.length;
    const revision = studio.last().revision;
    for (let step = 0; step < 5; step += 1) act(() => studio.context().features.sources.updateSource(studio.sources[0]!.id, (source) => ({ ...source, name: `Title ${step}` })));
    await studio.advance(60);
    expect(studio.states).toHaveLength(before + 1);
    expect(studio.last().revision).toBeGreaterThan(revision);
    studio.view.unmount();
    expect(studio.last()).toBeNull();
  });
});

describe('commands from another operator, past the lock on this one', () => {
  it('chooses, transitions, switches Studio Mode, visibility and the mixer', async () => {
    const studio = await mount({ lockedReason: 'Alex controls Stream' });
    const [title, , , mic] = studio.sources;
    expect(await studio.send({ type: 'chooseScene', sceneId: 'two' })).toEqual([{ ok: true }]);
    expect(studio.last()).toMatchObject({ previewSceneId: 'two', programSceneId: studio.first });
    expect(await studio.send({ type: 'setTransition', transitionType: 'Cut', color: '#112233', durationMs: 1 })).toEqual([{ ok: true }]);
    expect(studio.last().transition).toMatchObject({ type: 'Cut', color: '#112233', durationMs: 50 });
    expect(await studio.send({ type: 'transition', sceneId: 'two' })).toEqual([{ ok: true }]);
    expect(studio.last().programSceneId).toBe('two');
    expect(await studio.send({ type: 'setSourceVisible', sceneId: studio.first, sourceId: title!.id, visible: false })).toEqual([{ ok: true }]);
    expect(studio.last().scenes[0]!.sources.find(({ id }) => id === title!.id)!.visible).toBe(false);
    await studio.send({ type: 'chooseScene', sceneId: studio.first });
    const muted = studio.last().mixer.find(({ sourceId }) => sourceId === mic!.id)!.muted;
    expect(await studio.send({ type: 'setMixer', sourceId: mic!.id, volume: 0.25, muted: !muted })).toEqual([{ ok: true }]);
    expect(studio.last().mixer.find(({ sourceId }) => sourceId === mic!.id)).toMatchObject({ volume: 0.25, muted: !muted });
    expect(await studio.send({ type: 'setStudioMode', enabled: false })).toEqual([{ ok: true }]);
    expect(studio.last().studioMode).toBe(false);
  });

  it('lets only the first of two transitions in a row through, and the next one once it has ended', async () => {
    const studio = await mount();
    const results = await studio.send({ type: 'transition', sceneId: 'two' }, { type: 'transition', sceneId: 'three' });
    expect(results).toEqual([{ ok: true }, { ok: false, reason: 'A transition is already running' }]);
    expect(studio.last()).toMatchObject({ programSceneId: 'two', transition: { active: true } });
    act(() => drawn.onTransitionEnd!());
    expect(await studio.send({ type: 'transition', sceneId: 'three' })).toEqual([{ ok: true }]);
    expect(studio.last().programSceneId).toBe('three');
  });

  it('answers with a readable reason', async () => {
    const studio = await mount();
    const [scene, source, input, type, unknown] = await studio.send(
      { type: 'chooseScene', sceneId: 'gone' }, { type: 'setSourceVisible', sceneId: 'two', sourceId: 'gone', visible: true },
      { type: 'setMixer', sourceId: 'gone', volume: 1 }, { type: 'setTransition', transitionType: 'Star', color: '#000000', durationMs: 300 }, { type: 'nope' } as never,
    );
    expect(scene).toEqual({ ok: false, reason: 'That scene no longer exists' });
    expect(source).toEqual({ ok: false, reason: 'That source no longer exists' });
    expect(input).toEqual({ ok: false, reason: 'That mixer channel no longer exists' });
    expect(type).toEqual({ ok: false, reason: 'The host does not have that transition' });
    expect(unknown).toEqual({ ok: false, reason: 'The host does not understand that command' });
  });
});

describe('the lock on this operator', () => {
  const liveOf = ({ runtime: { project }, features: { scenes, program } }: WorkbenchContextValue) => ({
    scenes: project.scenes, studioMode: project.studioMode, active: project.activeSceneId, live: project.liveSceneId, output: project.output,
    program: program.programSceneId, type: scenes.transitionType, transition: scenes.transition,
  });
  const everyBypass: Array<[string, (context: WorkbenchContextValue, sourceId: string) => unknown]> = [
    ['choosing a scene', ({ features }) => features.scenes.chooseScene('two')],
    ['a transition', ({ features }) => features.scenes.transitionScene('two')],
    ['Studio Mode', ({ features }) => features.scenes.toggleStudioMode()],
    ['the transition type', ({ features }) => features.scenes.setTransitionType('Cut')],
    ['the mixer', ({ features }, id) => features.sources.updateSourceAudio(id, { volume: 0.1 })],
    ['visibility', ({ features }, id) => features.sources.updateSource(id, (source) => ({ ...source, visible: !source.visible }))],
    ['undo', ({ features }) => features.workspace.undoSceneEdit()],
    ['redo', ({ features }) => features.workspace.redoSceneEdit()],
    ['a direct project write', ({ features }) => features.workspace.setProjectValue((project) => ({ ...project, liveSceneId: 'two' }))],
  ];

  it.each(everyBypass)('refuses %s in and out of Studio Mode', async (_name, act_) => {
    for (const studioMode of [true, false]) {
      const studio = await mount({ studioMode, lockedReason: 'Alex controls Stream' });
      const before = liveOf(studio.context());
      act(() => { act_(studio.context(), studio.sources[3]!.id); });
      await studio.advance(50);
      expect(liveOf(studio.context())).toEqual(before);
      studio.view.unmount();
    }
  });

  it('refuses every global shortcut', async () => {
    const studio = await mount({ lockedReason: 'Alex controls Stream' });
    const before = liveOf(studio.context());
    for (const action of ['toggleRecording', 'toggleStreaming', 'toggleReplayBuffer', 'saveReplay', 'switchScene:two', `toggleSourceVisibility:${studio.sources[0]!.id}`]) {
      act(() => hotkey.press!(action));
      await studio.advance(20);
    }
    const { features } = studio.context();
    expect(liveOf(studio.context())).toEqual(before);
    expect([features.recording.isActive(), features.replayBuffer.isActive(), features.streaming.isOutputActive('youtube'), features.streaming.streamDialogOpen]).toEqual([false, false, false, false]);
    // The same key works once the role is back, so the refusal above was the lock.
    studio.update({ lockedReason: null, watched: false });
    act(() => hotkey.press!('switchScene:two'));
    await studio.advance(20);
    expect(studio.context().runtime.project.activeSceneId).toBe('two');
  });

  it('refuses edits only while they would be on air at once', async () => {
    const rename = (context: WorkbenchContextValue, id: string) => context.features.sources.updateSource(id, (source) => ({ ...source, name: 'Renamed' }));
    const live = await mount({ studioMode: false, lockedReason: 'Alex controls Stream' });
    act(() => rename(live.context(), live.sources[0]!.id));
    expect(live.context().runtime.project.scenes[0]!.sources[0]!.name).toBe('Title');
    live.view.unmount();
    const studio = await mount({ studioMode: true, lockedReason: 'Alex controls Stream' });
    act(() => rename(studio.context(), studio.sources[0]!.id));
    expect(studio.context().runtime.project.scenes[0]!.sources[0]!.name).toBe('Renamed');
  });

  it('refuses outputs, recording and replay, and opens again when the role comes back', async () => {
    const studio = await mount({ lockedReason: 'Alex controls Stream' });
    const { streaming, recording, replayBuffer } = studio.context().features;
    await act(async () => {
      await Promise.all([streaming.goLiveForService('youtube'), streaming.startSelectedDestinations(), recording.startRecording(), replayBuffer.startReplayBuffer()]);
    });
    const { features } = studio.context();
    expect(features.streaming.isOutputActive('youtube')).toBe(false);
    expect(features.streaming.streamDialogOpen).toBe(false);
    expect(features.recording.isActive()).toBe(false);
    expect(features.replayBuffer.isActive()).toBe(false);
    studio.update({ lockedReason: null, watched: false });
    act(() => studio.context().features.scenes.chooseScene('two'));
    expect(studio.context().runtime.project.activeSceneId).toBe('two');
  });
});

describe('pictures', () => {
  it('are made only while somebody watches, small, four times a second, and of Preview only in Studio Mode', async () => {
    const studio = await mount();
    await studio.advance(2000);
    expect(studio.frames).toHaveLength(0);
    const published = studio.states.length;
    studio.update({ lockedReason: null, watched: true });
    await studio.advance(990);
    expect(studio.states.length).toBe(published + 1);
    expect(studio.frames.filter(({ view }) => view === 'program')).toHaveLength(4);
    expect(studio.frames.filter(({ view }) => view === 'preview')).toHaveLength(4);
    expect(sizes.every(([width, height]) => width === 960 && height === 540)).toBe(true);
    expect(drawn.rates).toContain(4);
    await studio.send({ type: 'setStudioMode', enabled: false });
    studio.frames.length = 0;
    await studio.advance(500);
    expect(new Set(studio.frames.map(({ view }) => view))).toEqual(new Set(['program']));
    studio.update({ lockedReason: null, watched: false });
    studio.frames.length = 0;
    await studio.advance(2000);
    expect(studio.frames).toHaveLength(0);
  });
});

describe('control from outside the page', () => {
  it('says what is live as it changes, and hands the runner over only while there is a project', async () => {
    const studio = await mount({ studioMode: false });
    expect(studio.live).toHaveLength(1);
    expect(studio.live[0]).toMatchObject({ collectionId: expect.any(String), programSceneId: studio.first, channels: { youtube: 'off', recording: 'off', replay: 'off' } });
    expect(await studio.send({ type: 'transition', sceneId: 'two' })).toEqual([{ ok: true }]);
    await studio.advance(1_000);
    expect(studio.live.at(-1)).toMatchObject({ programSceneId: 'two' });
    expect(studio.live).toHaveLength(2);
    studio.view.unmount();
    expect(studio.live.at(-1)).toBeNull();
    expect(studio.runner()).toBeNull();
  });
});
