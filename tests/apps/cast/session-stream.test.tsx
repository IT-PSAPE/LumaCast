// @vitest-environment jsdom
import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_OFF, type SessionRole, type SessionState } from '@lumacast/protocol';
import type { RemoteStudioState } from '@lumacast/stream-model';

const fixture = vi.hoisted(() => ({
  mode: 'show', settingsTab: 'appearance',
  runtimeMounted: vi.fn(), runtimeUnmounted: vi.fn(),
}));
// The real page and nothing else: a client that reached for any other part of the studio would fail here.
vi.mock('@lumacast/stream-studio', () => import('../../../packages/stream-studio/src/remote/remote-stream-page'));

vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode, settingsTab: fixture.settingsTab } }),
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-runtime', async () => {
  const { createElement, useEffect } = await import('react');
  return { default: ({ placement }: { placement: string }) => {
    useEffect(() => { fixture.runtimeMounted(); return () => { fixture.runtimeUnmounted(); }; }, []);
    return createElement('div', null, 'Local studio: ' + placement);
  } };
});

import { StreamHost } from '../../../apps/cast/renderer/application/stream/stream-host';
import { useSessionStream } from '../../../apps/cast/renderer/contexts/session/session-stream';
import { StreamSettingsOutlet } from '../../../apps/cast/renderer/features/stream-settings';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import { useSessionStore } from '../../../apps/cast/renderer/contexts/session/session-store';

function session(selfId: 'host' | 'me', owners: Partial<Record<SessionRole, string>> = {}, epoch = 1): SessionState {
  const member = (id: string, name: string) => ({ id, name });
  return {
    phase: 'active', sessionId: 's', sessionName: 'Sunday', epoch, selfId, connection: 'connected', joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0,
    roster: { revision: 1, hostId: 'host', members: [member('host', 'Sam'), member('me', 'Alex')], owners: { show: 'host', stream: 'host', automation: 'host', ...owners } },
  } as unknown as SessionState;
}

const studio: RemoteStudioState = {
  revision: 1, studioMode: true, previewSceneId: 'one', programSceneId: 'two', scenes: [{ id: 'one', name: 'One', sources: [] }, { id: 'two', name: 'Two', sources: [] }],
  transition: { type: 'Fade', color: '#000000', durationMs: 300, active: false, types: ['Fade'] }, canTransition: true, mixer: [], channels: [],
};

const events = { stream: null as null | ((state: unknown) => void), watched: null as null | ((watched: boolean) => void), hotkey: null as null | ((action: string) => void) };
const api = {
  startStreamRuntime: vi.fn(async () => undefined), prepareStreamShortcuts: vi.fn(() => new Promise(() => undefined)),
  sessionWatchStream: vi.fn(async () => undefined), sessionSendStream: vi.fn(async () => ({ ok: true })),
  onSessionStream: (listener: (state: unknown) => void) => { events.stream = listener; return () => { events.stream = null; }; },
  onSessionStreamWatched: (listener: (watched: boolean) => void) => { events.watched = listener; return () => { events.watched = null; }; },
  onSessionStreamFrame: () => () => undefined,
};
const getUserMedia = vi.fn();
const tree = () => <><StreamSettingsOutlet /><StreamHost /></>;
const setSession = (next: SessionState) => act(() => useSessionStore.setState({ session: next }));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.mode = 'show';
  fixture.settingsTab = 'appearance';
  events.hotkey = null;
  Reflect.set(window, 'castApi', api);
  Reflect.set(window, 'streamApi', { onGlobalHotkey: (listener: (action: string) => void) => { events.hotkey = listener; return () => { events.hotkey = null; }; } });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  useSessionStore.setState({ session: SESSION_OFF, resolved: true });
  useSessionStream.setState({ studio: null, watched: false });
  useOutputChannelsStore.setState({ channels: [], activeIds: new Set(), reports: {} });
});
afterEach(() => { cleanup(); for (const key of ['castApi', 'streamApi']) Reflect.deleteProperty(window, key); Reflect.deleteProperty(navigator, 'mediaDevices'); });

it('closes all four ways to start the local studio on a client', async () => {
  useSessionStore.setState({ session: session('me') });
  useOutputChannelsStore.setState({
    channels: [{ id: 'feed', name: 'Feed', input: 'stream-program', hiddenLayers: [], destination: { kind: 'display', displayId: null, displayName: null }, autoStart: false }],
    activeIds: new Set(['feed']),
  });
  const view = render(tree());
  expect(useOutputChannelsStore.getState().reports.feed).toMatchObject({ kind: 'unavailable', message: "Stream runs on the session's host." });
  expect(events.hotkey).toBeNull();
  expect(api.prepareStreamShortcuts).not.toHaveBeenCalled();
  fixture.mode = 'settings';
  fixture.settingsTab = 'stream-audio';
  view.rerender(tree());
  expect(screen.getByText("Stream is set up on the session's host")).toBeTruthy();
  fixture.mode = 'stream';
  view.rerender(tree());
  expect(await screen.findByText('Opening Stream on the host')).toBeTruthy();
  expect(fixture.runtimeMounted).not.toHaveBeenCalled();
  expect(api.startStreamRuntime).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
});

it('takes the local studio down on join and brings it back only when it is wanted again', async () => {
  fixture.mode = 'stream';
  const view = render(tree());
  expect(await screen.findByText('Local studio: screen')).toBeTruthy();
  setSession({ phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Sunday', hostName: 'Sam', code: null, stage: 'waiting' });
  expect(fixture.runtimeUnmounted).not.toHaveBeenCalled();
  setSession({ phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Sunday', hostName: 'Sam', code: null, stage: 'copying' });
  expect(fixture.runtimeUnmounted).toHaveBeenCalledOnce();
  setSession(session('me'));
  fixture.mode = 'show';
  view.rerender(tree());
  setSession(SESSION_OFF);
  expect(fixture.runtimeMounted).toHaveBeenCalledOnce();
  fixture.mode = 'stream';
  view.rerender(tree());
  expect(await screen.findByText('Local studio: screen')).toBeTruthy();
});

it('watches only while the page is visible, again for a new host, and sends commands when it holds the role', async () => {
  useSessionStore.setState({ session: session('me', { stream: 'me' }) });
  fixture.mode = 'stream';
  const view = render(tree());
  expect(api.sessionWatchStream.mock.calls).toEqual([[true]]);
  act(() => events.stream!(studio));
  const button = await screen.findByRole('button', { name: 'Transition scene' });
  fireEvent.click(button);
  expect(api.sessionSendStream).toHaveBeenCalledExactlyOnceWith({ type: 'transition', sceneId: 'one' });
  setSession(session('me', { stream: 'me' }, 2));
  expect(api.sessionWatchStream.mock.calls).toEqual([[true], [false], [true]]);
  setSession(session('me', {}, 2));
  expect(document.body.textContent).toContain('Sam controls Stream');
  fireEvent.click(screen.getByRole('button', { name: 'Transition scene' }));
  expect(api.sessionSendStream).toHaveBeenCalledOnce();
  act(() => events.stream!({ broken: true }));
  expect(screen.getByText('Opening Stream on the host')).toBeTruthy();
  fixture.mode = 'show';
  view.rerender(tree());
  expect(api.sessionWatchStream).toHaveBeenLastCalledWith(false);
});

it('starts the host studio when somebody watches or takes the role, and not before', async () => {
  useSessionStore.setState({ session: session('host') });
  const view = render(tree());
  expect(fixture.runtimeMounted).not.toHaveBeenCalled();
  act(() => events.watched!(true));
  await waitFor(() => expect(fixture.runtimeMounted).toHaveBeenCalledOnce());
  view.unmount();
  useSessionStream.setState({ watched: false });
  render(tree());
  expect(fixture.runtimeMounted).toHaveBeenCalledOnce();
  setSession(session('host', { stream: 'me' }));
  await waitFor(() => expect(fixture.runtimeMounted).toHaveBeenCalledTimes(2));
});

it.each([['leaves', SESSION_OFF], ['takes over as host', session('host', {}, 2)]])('asks for the system-wide shortcuts again when a client %s, without the studio', (_how, next) => {
  render(tree());
  expect(api.prepareStreamShortcuts).toHaveBeenCalledOnce();
  setSession(session('me'));
  expect(events.hotkey).toBeNull();
  expect(api.prepareStreamShortcuts).toHaveBeenCalledOnce();
  setSession(next);
  expect(events.hotkey).not.toBeNull();
  expect(api.prepareStreamShortcuts).toHaveBeenCalledTimes(2);
  expect(fixture.runtimeMounted).not.toHaveBeenCalled();
});

it('does not take the shortcuts on a reloaded client while main is still being asked', () => {
  function Bridge() { useLayoutEffect(() => { useSessionStore.setState({ resolved: false }); }, []); return null; }
  render(<><StreamHost /><Bridge /></>);
  expect(api.prepareStreamShortcuts).not.toHaveBeenCalled();
  act(() => useSessionStore.setState({ session: session('me'), resolved: true }));
  expect(api.prepareStreamShortcuts).not.toHaveBeenCalled();
  setSession(SESSION_OFF);
  expect(api.prepareStreamShortcuts).toHaveBeenCalledOnce();
});

it('after a reload, asks for what it missed and says it is not watching', () => {
  const sessionGetState = vi.fn(async () => SESSION_OFF);
  Reflect.set(window, 'castApi', { ...api, sessionGetState: () => { expect(events.watched).not.toBeNull(); return sessionGetState(); } });
  useSessionStore.setState({ session: session('me') });
  render(tree());
  expect(sessionGetState).toHaveBeenCalledOnce();
  expect(api.sessionWatchStream.mock.calls).toEqual([[false]]);
});
