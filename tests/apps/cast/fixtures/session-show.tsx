import { useState, type ReactNode } from 'react';
import { act, render } from '@testing-library/react';
import { vi } from 'vitest';
import type { Automation, Cue, TriggerBinding } from '@lumacast/automation';
import type { MediaAsset, Overlay, PlaylistRow, Slide, Stage, Timer } from '@lumacast/composition';
import {
  SESSION_OFF,
  type AppSnapshot, type SessionActionResult, type SessionLiveIntent, type SessionLiveState, type SessionPerformedInput,
  type SessionPerformRequest, type SessionProjectChange, type SessionRole, type SessionState,
} from '@lumacast/protocol';
import { SessionBridge } from '@renderer/application/session/session-bridge';
import { AppProvider } from '@renderer/contexts/app-context';
import { useAppStore } from '@renderer/contexts/app-store';
import { AssetEditorProvider } from '@renderer/contexts/asset-editor/asset-editor-context';
import { NavigationProvider, useNavigation } from '@renderer/contexts/navigation-context';
import { ObservabilityPortProvider } from '@renderer/contexts/observability-port';
import { PlaybackProvider, usePlayback, usePlaybackCommands, useStagePlayback } from '@renderer/contexts/playback/playback-context';
import { PlaybackSchedulesProvider, usePlaybackSchedules } from '@renderer/contexts/playback-schedules-context';
import { setSessionNotifier, useSessionStore } from '@renderer/contexts/session/session-store';
import { SlideProvider, useSlides } from '@renderer/contexts/slide-context';
import { TimersProvider, useTimers } from '@renderer/contexts/timers/timers-context';
import { WorkbenchProvider } from '@renderer/contexts/workbench-context';
import { AutomationProvider, useAutomation, useAutomationRun } from '@renderer/features/automation/automation-context';
import { useClearAllOutput } from '@renderer/hooks/use-clear-all-output';

// The real live providers, store and session bridge around a stand-in for main.

const media = vi.hoisted(() => ({
  videos: new Map<string, HTMLVideoElement>(), listeners: new Set<() => void>(), audio: new Set<HTMLAudioElement>(),
}));
vi.mock('@renderer/runtime/ndi-audio-capture', () => ({
  addNdiAudioElement: (element: HTMLMediaElement) => { if (element instanceof HTMLAudioElement) media.audio.add(element); },
  removeNdiAudioElement: (element: HTMLAudioElement) => { media.audio.delete(element); },
}));
vi.mock('@lumacast/canvas', () => ({
  areImagesSettled: () => true,
  whenImagesSettle: () => () => {},
  getLayerVideoElement: (src: string) => media.videos.get(src) ?? null,
  isLayerVideoBroken: () => false,
  retryLayerVideo: () => {},
  subscribeToVideoPool: (listener: () => void) => {
    media.listeners.add(listener);
    return () => { media.listeners.delete(listener); };
  },
  retainVideoSource: (src: string, initial: { loop: boolean; muted: boolean; volume: number }) => {
    const element = document.createElement('video');
    const setOptions = (options: typeof initial) => Object.assign(element, { loop: options.loop, muted: options.muted, volume: options.volume });
    setOptions(initial);
    loaded(element);
    media.videos.set(src, element);
    for (const listener of [...media.listeners]) listener();
    const release = () => { media.videos.delete(src); };
    // Everything here has loaded, so nothing is held.
    return { setOptions, release, handOver: (_next: string, onReleased?: () => void) => { release(); onReleased?.(); } };
  },
}));

export const DURATION = 100;
function loaded(element: HTMLMediaElement) {
  Object.defineProperty(element, 'duration', { configurable: true, value: DURATION });
  Object.defineProperty(element, 'readyState', { configurable: true, value: 4 });
}
export const audioElement = () => [...media.audio][0]!;
export const videoElement = (id = 'v') => media.videos.get(`/${id}`)!;

const paused = new WeakMap<HTMLMediaElement, boolean>();
export function installMedia() {
  media.videos.clear();
  media.listeners.clear();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) { return paused.get(this) ?? true; });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false);
    this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    const was = paused.get(this) ?? true;
    paused.set(this, true);
    if (!was) this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
}
/** The browser stops an element that ran out before it says so. */
export function endMedia(element: HTMLMediaElement) {
  paused.set(element, true);
  Object.defineProperty(element, 'ended', { configurable: true, value: true });
  act(() => { element.dispatchEvent(new Event('ended')); });
}

// ─── Project ────────────────────────────────────────────────────────

const at = { createdAt: '', updatedAt: '' };
const owner = {
  presentationId: null, lyricId: null, presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null,
};
const slide = (id: string, order: number, presentationId = 'deck'): Slide => ({
  id, ...owner, presentationId, backgroundSource: 'local', kind: 'presentation', width: 1920, height: 1080, notes: '', order, ...at,
});
const asset = (id: string, type: MediaAsset['type'], order: number): MediaAsset => ({
  id, name: id, type, src: `/${id}`, width: null, height: null, duration: null, codec: null, order, ...at,
});
const overlay = (id: string, order: number, animation: Overlay['animation'] = { kind: 'none', durationMs: 0 }): Overlay => ({
  id, slideId: `${id}-slide`, name: id, enabled: true, order, elements: [], animation, ...at,
});
const stage = (id: string, order: number): Stage => ({ id, slideId: `${id}-slide`, name: id, width: 1920, height: 1080, elements: [], order, ...at });
const timer = (id: string, order: number, patch: Partial<Timer> = {}): Timer => ({
  id, name: id, kind: 'countdown', durationSeconds: 60, targetTime: null, elapsedStartSeconds: 0, elapsedEndSeconds: null,
  allowOverrun: false, format: 'mm:ss', thresholds: [], order, ...at, ...patch,
});
const cue = (id: string, kind: Cue['kind'], payload: Cue['payload']): Cue => ({ id, kind, payload, failurePolicy: 'continue', ...at });
const automation = (id: string, order: number, cueId: string): Automation => ({
  id, name: id, description: '', order, scopeLevel: 'global', onScopeExit: 'none', loopEnabled: false, loopCount: null, ...at,
  steps: [{ kind: 'cue', id: `${id}-cue`, cueId }, { kind: 'wait', id: `${id}-wait`, durationMs: 10_000 }],
});
const binding = (id: string, triggerType: TriggerBinding['triggerType'], sourceId: string | null, targetId: string): TriggerBinding => ({
  id, triggerType, sourceId, targetType: 'cue', targetId, config: {}, enabled: true, ...at,
});
const row = (id: string, playlistId: string, presentationId: string, order: number): PlaylistRow => ({
  id, playlistId, kind: 'item', reference: { type: 'presentation', itemId: presentationId } as never, presentationId, lyricId: null, order, ...at,
});

export const createProject = (patch: Partial<AppSnapshot> = {}): AppSnapshot => ({
  presentations: [{ id: 'deck', title: 'Deck', order: 0, ...at }, { id: 'other', title: 'Other', order: 1, ...at }],
  lyrics: [], slideElements: [], presentationThemes: [], lyricThemes: [], overlayThemes: [],
  slides: [slide('one', 0), slide('two', 1), slide('three', 2), slide('else', 0, 'other')],
  mediaAssets: [asset('a', 'audio', 0), asset('b', 'audio', 1), asset('v', 'video', 2), asset('w', 'video', 3), asset('i', 'image', 4)],
  overlays: [overlay('logo', 0), overlay('lower', 1), overlay('brief', 2, { kind: 'none', durationMs: 0, autoClearDurationMs: 2_000 })],
  stages: [stage('front', 0)],
  playlists: [{ id: 'list', name: 'List', icon: null, order: 0, ...at }, { id: 'second', name: 'Second', icon: null, order: 1, ...at }],
  playlistEntries: [row('row', 'list', 'deck', 0), row('far-row', 'second', 'other', 0)],
  cues: [cue('show-logo', 'overlay.activate', { overlayId: 'logo' }), cue('show-image', 'mediaLayer.set', { assetId: 'i' })],
  automations: [automation('auto', 0, 'show-logo')],
  triggerBindings: [],
  playbackSchedules: [],
  timers: [timer('five', 0), timer('ten', 1)],
  ...patch,
});
export { binding };

// ─── Main ───────────────────────────────────────────────────────────

type Events = { state: SessionState; live: SessionLiveState; perform: SessionPerformRequest; project: SessionProjectChange };
type Listener = (payload: never) => void;

export interface FakeMain {
  sent: SessionLiveIntent[];
  answer: (intent: SessionLiveIntent) => Promise<SessionActionResult>;
  published: SessionLiveState[];
  performed: SessionPerformedInput[];
  session: SessionState;
  /** What main last held of the show. It repeats this whenever a window asks for the session state. */
  live: SessionLiveState | null;
  /** The project in this machine's open database. */
  load: () => Promise<AppSnapshot>;
  emit<K extends keyof Events>(event: K, payload: Events[K]): void;
}

export function installMain(project: AppSnapshot, session: SessionState = SESSION_OFF): FakeMain {
  const listeners = new Map<string, Set<Listener>>();
  const channel = (event: string) => (listener: Listener) => {
    const set = listeners.get(event) ?? new Set();
    listeners.set(event, set.add(listener));
    return () => { set.delete(listener); };
  };
  const main: FakeMain = {
    sent: [], published: [], performed: [], session, live: null,
    answer: async () => ({ ok: true }),
    load: async () => project,
    emit: (event, payload) => {
      // Not batched by React: main's events arrive on their own.
      act(() => { for (const listener of [...listeners.get(event) ?? []]) listener(payload as never); });
    },
  };
  const api: Record<string, unknown> = {
    platform: 'darwin',
    getSnapshot: () => main.load(),
    getSnapshotText: async () => JSON.stringify(await main.load()),
    sessionGetState: async () => {
      if (main.live) for (const listener of [...listeners.get('live') ?? []]) listener(main.live as never);
      return main.session;
    },
    sessionSendLive: (intent: SessionLiveIntent) => { main.sent.push(intent); return main.answer(intent); },
    sessionPublishLive: async (state: SessionLiveState) => { main.published.push(structuredClone(state)); },
    sessionPerformed: async (input: SessionPerformedInput) => { main.performed.push(input); },
    onSessionState: channel('state'), onSessionLive: channel('live'), onSessionPerform: channel('perform'), onSessionProject: channel('project'),
  };
  vi.stubGlobal('castApi', new Proxy(api, {
    get: (target, key) => {
      if (typeof key !== 'string') return undefined;
      if (key in target) return target[key];
      return key.startsWith('on') ? () => () => undefined : async () => undefined;
    },
  }));
  return main;
}

const everyRole = ['show', 'stream', 'automation'] as const satisfies readonly SessionRole[];
type Active = Extract<SessionState, { phase: 'active' }>;
function active(hostId: 'ana' | 'ben', roles: readonly SessionRole[], patch: Partial<Active>): Active {
  const ownerOf = (role: SessionRole) => (roles.includes(role) ? 'ben' : 'ana');
  return {
    phase: 'active', sessionId: 'session', sessionName: 'Sunday', epoch: 1, selfId: 'ben', connection: 'connected',
    joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0,
    roster: {
      hostId,
      members: [
        { id: 'ana', name: 'Ana', joinOrder: 0, canHost: true, online: true },
        { id: 'ben', name: 'Ben', joinOrder: 1, canHost: true, online: true },
      ],
      owners: { show: ownerOf('show'), stream: ownerOf('stream'), automation: ownerOf('automation') },
    },
    ...patch,
  };
}
/** This machine is always Ben. */
export const asClient = (roles: readonly SessionRole[] = everyRole, patch: Partial<Active> = {}) => active('ana', roles, patch);
export const asHost = (roles: readonly SessionRole[] = everyRole, patch: Partial<Active> = {}) => active('ben', roles, patch);
export const copying: SessionState = { phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Sunday', hostName: 'Ana', code: null, stage: 'copying' };

// ─── Show ───────────────────────────────────────────────────────────

function useEverything() {
  return {
    navigation: useNavigation(), slides: useSlides(), playback: usePlayback(), commands: usePlaybackCommands(), stage: useStagePlayback(),
    timers: useTimers(), schedules: usePlaybackSchedules(), automation: useAutomation(), run: useAutomationRun('auto'),
    clearAll: useClearAllOutput(),
  };
}
type Show = ReturnType<typeof useEverything>;

const observability = { record: vi.fn() };
function Providers({ children }: { children: ReactNode }) {
  const [port] = useState(observability);
  return (
    <WorkbenchProvider><ObservabilityPortProvider port={port}><AppProvider><TimersProvider><AssetEditorProvider><NavigationProvider>
      <PlaybackProvider><SlideProvider><PlaybackSchedulesProvider><AutomationProvider observability={port}>
        {children}
      </AutomationProvider></PlaybackSchedulesProvider></SlideProvider></PlaybackProvider>
    </NavigationProvider></AssetEditorProvider></TimersProvider></AppProvider></ObservabilityPortProvider></WorkbenchProvider>
  );
}

/** The element has read its file, as `openShow` arranges for audio that is armed later. */
export function loadMedia(element: HTMLMediaElement) {
  loaded(element);
  act(() => { element.dispatchEvent(new Event('loadedmetadata')); });
}

export async function openShow(children?: ReactNode, { audioLoaded = true } = {}) {
  let current!: Show;
  const notices: string[] = [];
  setSessionNotifier((reason) => { notices.push(reason); });
  function Probe() {
    current = useEverything();
    return null;
  }
  const view = render(<Providers><SessionBridge />{children}<Probe /></Providers>);
  await settle();
  if (audioLoaded && audioElement()) loaded(audioElement());
  return { get show() { return current; }, notices, unmount: view.unmount };
}
export const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** The session store and the project store outlive a test's render. */
export function resetStores() {
  act(() => { useAppStore.getState().handleSessionState(SESSION_OFF); });
  useAppStore.setState({ snapshot: null });
  useSessionStore.setState({ session: SESSION_OFF, resolved: true, clearing: false });
}

export const liveState = (patch: Partial<SessionLiveState> = {}): SessionLiveState => {
  const transport = { assetId: null, playing: false, loop: true, muted: false, volume: 1, positionSeconds: 0, sampledAtMs: 0 };
  return {
    contentSeq: 1, slide: null, contentVisible: true, mediaAssetId: null, overlayMode: 'single', overlays: [], stageId: null, stageMessage: null,
    audio: transport, video: transport, timers: {}, activeSyncKind: null, scheduleSuspended: false, automationRuns: [], ...patch,
  };
};
