// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_OFF, type SessionState } from '@lumacast/protocol';

const fixture = vi.hoisted(() => ({ provider: vi.fn(), bridge: null as null | Record<string, never>, bridgeMounted: vi.fn(), control: null as null | import('@lumacast/stream-studio').StudioControlProps }));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setSettingsTab: vi.fn(), setWorkbenchMode: vi.fn() }, overlayStack: { stack: [] } }),
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-outputs', () => ({ StreamOutputs: () => null, StreamOutputsFailure: () => null, useCastFeeds: () => [] }));
vi.mock('../../../apps/cast/renderer/application/stream/stream-publishers', () => ({ StreamFiguresPublisher: () => null, StreamShortcutGate: () => null, StreamSummaryPublisher: () => null }));
vi.mock('../../../apps/cast/renderer/screens/stream/page', () => ({ StreamScreen: () => 'Stream screen' }));
vi.mock('@lumacast/stream-studio', async () => {
  const { useEffect } = await import('react');
  return {
    CHANNEL_KINDS: [], useChannelVisibility: () => ({ shown: [] }), useStreamStudio: () => ({ ready: false }), StreamSettingsPage: () => null,
    StreamStudioProvider: ({ children, ...props }: { children: React.ReactNode }) => { fixture.provider(props); return children; },
    StudioControl: (props: import('@lumacast/stream-studio').StudioControlProps) => { fixture.control = props; return null; },
    RemoteStudioBridge: (props: Record<string, never>) => {
      fixture.bridge = props;
      useEffect(() => { fixture.bridgeMounted(); return () => { fixture.bridge = null; }; }, []);
      return null;
    },
  };
});

import StreamRuntime from '../../../apps/cast/renderer/application/stream/stream-runtime';
import { useSessionStream } from '../../../apps/cast/renderer/contexts/session/session-stream';
import { createStreamShortcutRelay } from '../../../apps/cast/renderer/application/stream/stream-shortcut-relay';
import { useSessionStore } from '../../../apps/cast/renderer/contexts/session/session-store';
import { performStreamCommand } from '../../../apps/cast/renderer/contexts/session/stream-performer';

const session = (streamOwner: string): SessionState => ({
  phase: 'active', sessionId: 's', sessionName: 'Sunday', epoch: 1, selfId: 'host', connection: 'connected', joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0,
  roster: { revision: 1, hostId: 'host', members: [{ id: 'host', name: 'Sam' }, { id: 'me', name: 'Alex' }], owners: { show: 'host', stream: streamOwner, automation: 'host' } },
} as unknown as SessionState);
const api = { startStreamRuntime: async () => undefined, sessionPublishStream: vi.fn(async () => undefined), sessionPublishStreamFrame: vi.fn(async () => undefined) };

beforeEach(() => { vi.clearAllMocks(); fixture.bridge = null; Reflect.set(window, 'castApi', api); useSessionStore.setState({ session: SESSION_OFF }); useSessionStream.setState({ watched: false }); });
afterEach(() => { cleanup(); Reflect.deleteProperty(window, 'castApi'); });

const lockOf = () => (fixture.provider.mock.calls.at(-1)![0] as { lockedReason: string | null }).lockedReason;

it('publishes and performs only while hosting, and locks this operator while somebody else has Stream', async () => {
  const relay = createStreamShortcutRelay(() => undefined);
  render(<StreamRuntime placement="screen" settingsPage={null} relay={relay} />);
  expect(await screen.findByText('Stream screen')).toBeTruthy();
  expect(fixture.bridge).toBeNull();
  expect(lockOf()).toBeNull();
  act(() => useSessionStore.setState({ session: session('host') }));
  expect(lockOf()).toBeNull();
  act(() => useSessionStore.setState({ session: session('me') }));
  expect(lockOf()).toBe('Alex controls Stream');
  act(() => useSessionStream.setState({ watched: true }));
  const bridge = fixture.bridge as unknown as {
    watched: boolean; onState: (state: unknown) => void; onFrame: (frame: unknown) => void;
  };
  expect(fixture.bridgeMounted).toHaveBeenCalledOnce();
  expect(bridge.watched).toBe(true);
  bridge.onState({ revision: 1 });
  bridge.onFrame({ view: 'program' });
  expect(api.sessionPublishStream).toHaveBeenCalledWith({ revision: 1 });
  expect(api.sessionPublishStreamFrame).toHaveBeenCalledWith({ view: 'program' });

  const command = { type: 'transition', sceneId: 'two' };
  expect(await performStreamCommand(command, 'me', 1_000)).toEqual({ ok: false, reason: 'Stream is not ready on the host' });
  const perform = vi.fn(async (_command: unknown, _options?: { refusal?: () => string | null }) => ({ ok: true as const }));
  act(() => fixture.control!.onRunner(perform));
  expect(await performStreamCommand(command, 'me', 1_000)).toEqual({ ok: true });
  expect(perform).toHaveBeenCalledExactlyOnceWith(command, { refusal: expect.any(Function), receivedAtMs: 1_000 });
  // Asked again when a waiting command gets its turn, for a guest and for this machine's own operator.
  const refusal = perform.mock.calls[0]![1]!.refusal!;
  expect(refusal()).toBeNull();
  await performStreamCommand(command, 'host', 1_000);
  const ownRefusal = perform.mock.calls[1]![1]!.refusal!;
  expect(ownRefusal()).toBe('Alex controls Stream');
  act(() => useSessionStore.setState({ session: session('host') }));
  expect(refusal()).toBe('Sam controls Stream');
  expect(ownRefusal()).toBeNull();
  act(() => useSessionStore.setState({ session: SESSION_OFF }));
  expect(fixture.bridge).toBeNull();
  expect(await performStreamCommand(command, 'me', 1_000)).toMatchObject({ ok: false });
});
