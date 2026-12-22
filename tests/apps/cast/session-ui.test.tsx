// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_OFF, type SessionLiveState, type SessionState } from '@lumacast/protocol';
import { ConfirmProvider, Toaster } from '@lumacast/ui';
import { useLivePort, type LivePortName } from '@renderer/contexts/session/live-ports';
import { admitLive, sessionLockReason, useSessionStore } from '@renderer/contexts/session/session-store';
import { closeSessionDialog, openSessionDialog, useSessionDialog } from '@renderer/contexts/session-dialog-context';
import { DeferredAppOverlays } from '@renderer/application/deferred-app-overlays';
import { SessionNotices, SessionTrigger } from '@renderer/features/session';
import { SessionDialog } from '@renderer/features/session/session-dialog';

const api = vi.hoisted(() => ({
  sessionDiscover: vi.fn(async () => ({ suggestedName: null as string | null })), sessionStart: vi.fn(async (_input: object) => {}), sessionJoin: vi.fn(async (_input: object) => {}),
  sessionLeave: vi.fn(async () => {}), sessionAnswerJoin: vi.fn(async (_input: object) => {}), sessionAssignRole: vi.fn(async (_input: object) => {}),
  sessionRequestRole: vi.fn(async (_input: object) => {}), sessionAnswerRole: vi.fn(async (_input: object) => {}),
  sessionSaveCopy: vi.fn(async () => true), sessionDiscardCopy: vi.fn(async () => {}), sessionSendLive: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: api,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

vi.mock('@renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ isOpen: false }) }));
vi.mock('@renderer/features/agent', () => ({ AgentChatPopupGate: () => null }));

type Active = Extract<SessionState, { phase: 'active' }>;
type Off = Extract<SessionState, { phase: 'off' }>;

const member = (id: string, name: string, joinOrder: number, online = true) => ({ id, name, joinOrder, canHost: true, online });
function active(patch: Partial<Active> = {}, owners: Partial<Active['roster']['owners']> = {}): Active {
  return {
    phase: 'active', sessionId: 'session', sessionName: 'Sunday', epoch: 1, selfId: 'ana',
    roster: {
      hostId: 'ana', members: [member('ana', 'Ana', 0), member('ben', 'Ben', 1), member('cy', 'Cy', 2)],
      owners: { show: 'ana', stream: 'ana', automation: 'ana', ...owners },
    },
    connection: 'connected', joinRequests: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0, ...patch,
  };
}
const off = (patch: Partial<Off> = {}): Off => ({ phase: 'off', listings: [], lastEnd: null, keptCopy: null, ...patch });
const joining = (patch: Partial<Extract<SessionState, { phase: 'joining' }>> = {}): SessionState => (
  { phase: 'joining', sessionName: 'Sunday', hostName: 'Ana', code: '482913', stage: 'waiting', ...patch }
);
const show = (session: SessionState) => act(() => { useSessionStore.setState({ session }); });

let live: Partial<SessionLiveState> = {};
/** Stands in for a provider that holds something live. */
function Live({ name }: { name: LivePortName }) {
  useLivePort(name, { read: () => (name === 'playback' ? live : {}), apply: () => {} });
  return null;
}

function App() {
  const { isOpen } = useSessionDialog();
  return (
    <ConfirmProvider>
      {(['navigation', 'slide', 'playback', 'timers', 'schedules', 'automation'] as const).map((name) => <Live key={name} name={name} />)}
      <SessionTrigger />
      {isOpen ? <SessionDialog /> : null}
      <SessionNotices />
      <Toaster max={3} />
    </ConfirmProvider>
  );
}
async function openWith(session: SessionState) {
  useSessionStore.setState({ session });
  openSessionDialog();
  await act(async () => { render(<App />); });
  return screen.findByRole('dialog');
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); };

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
  Element.prototype.scrollIntoView ??= () => {};
  useSessionStore.setState({ session: SESSION_OFF });
  closeSessionDialog();
  live = {};
});
afterEach(async () => {
  act(() => { for (const dismiss of screen.queryAllByRole('button', { name: /dismiss/i })) fireEvent.click(dismiss); });
  await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Open Session' })).toHaveLength(0));
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

describe('session status button', () => {
  it('says what state the session is in', () => {
    render(<App />);
    expect(button('Session').textContent).toBe('Session');
    show(joining());
    expect(button('Session, Joining…')).toBeTruthy();
    show(active());
    expect(button('Session, 3 operators').textContent).toBe('3 operators');
    show(active({ roster: { ...active().roster, members: [member('ana', 'Ana', 0), member('ben', 'Ben', 1, false)] } }));
    expect(button('Session, 1 operator')).toBeTruthy();
    show(active({ connection: 'reconnecting', selfId: 'ben' }));
    expect(button('Session, Reconnecting…')).toBeTruthy();
    show(active({ connection: 'taking-over', selfId: 'ben' }));
    expect(button('Session, Taking Over…')).toBeTruthy();
    show(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    expect(button('Session, Needs Answer').className).toContain('text-warning');
  });

  it('does not ask for an answer to this operator’s own request', () => {
    render(<App />);
    show(active({ selfId: 'ben', roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(button('Session, 3 operators')).toBeTruthy();
  });

  it('opens the dialog, and Escape closes it and returns focus', async () => {
    render(<App />);
    const trigger = button('Session');
    trigger.focus();
    await click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Session' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('session dialog, off', () => {
  it('suggests a name without bringing it back over one the operator cleared', async () => {
    api.sessionDiscover.mockResolvedValueOnce({ suggestedName: 'Dana Lee' });
    await openWith(off());
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Your name' });
    await waitFor(() => expect(name.value).toBe('Dana Lee'));
    fireEvent.change(name, { target: { value: '' } });
    expect(name.value).toBe('');
    fireEvent.change(name, { target: { value: 'Dee' } });
    await click(button('Start Session'));
    expect(api.sessionStart).toHaveBeenCalledWith({ name: 'Dee’s Session', operatorName: 'Dee' });
  });

  it('looks for sessions, and starts one under a remembered name', async () => {
    await openWith(off());
    expect(api.sessionDiscover).toHaveBeenCalledOnce();
    expect(screen.getByText('Looking for sessions…')).toBeTruthy();
    await click(button('Start Session'));
    expect(api.sessionStart).not.toHaveBeenCalled();
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Your name' });
    expect(screen.getByText('Enter your name.')).toBeTruthy();
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: ' Ana ' } });
    expect(screen.queryByText('Enter your name.')).toBeNull();
    await click(button('Start Session'));
    expect(api.sessionStart).toHaveBeenCalledWith({ name: 'Ana’s Session', operatorName: 'Ana' });
    cleanup();
    await openWith(off());
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Your name' }).value).toBe(' Ana ');
  });

  it('joins a nearby session, and names one that cannot be joined', async () => {
    window.localStorage.setItem('lumacast.session.operator-name', 'Ben');
    await openWith(off({ listings: [
      { id: 'a', name: 'Sunday', hostName: 'Ana', memberCount: 3, compatible: true },
      { id: 'b', name: 'Youth', hostName: 'Cy', memberCount: 1, compatible: false },
    ] }));
    expect(screen.queryByText('Looking for sessions…')).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Sunday' })).getByText('3 operators')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Youth' })).getByText('Uses a different version of LumaCast')).toBeTruthy();
    expect(button('Join Youth').disabled).toBe(true);
    await click(button('Join Sunday'));
    expect(api.sessionJoin).toHaveBeenCalledWith({ listingId: 'a', operatorName: 'Ben' });
  });

  const transport = (assetId: string | null) => ({ assetId, playing: false, loop: true, muted: false, volume: 1, positionSeconds: 0, sampledAtMs: 0 });
  const slide = { itemRef: { type: 'lyric' as const, id: 'song' }, slideId: 'a', playlistEntryId: null };
  const run = { runId: 'r', automationId: 'x', startedAt: 0, outcome: null, steps: {}, paths: {} };
  const listings = [{ id: 'a', name: 'Sunday', hostName: 'Ana', memberCount: 1, compatible: true }];

  it.each<[string, Partial<SessionLiveState>]>([
    ['a slide', { slide }], ['media', { mediaAssetId: 'm' }], ['a stage', { stageId: 's' }],
    ['audio', { audio: transport('m') }], ['video', { video: transport('m') }],
    ['a timer', { timers: { t: { status: 'paused', startedAtMs: null, accumulatedMs: 5 } } }],
    ['an automation', { automationRuns: [{ ...run, endedAt: null }] }],
  ])('asks before joining replaces %s that is live', async (_what, state) => {
    window.localStorage.setItem('lumacast.session.operator-name', 'Ben');
    live = state;
    await openWith(off({ listings }));
    await click(button('Join Sunday'));
    const question = await screen.findByRole('alertdialog', { name: 'Join Sunday?' });
    expect(within(question).getByText('Joining replaces what is live on this machine.')).toBeTruthy();
    await click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(api.sessionJoin).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await click(button('Join Sunday'));
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Join' }));
    expect(api.sessionJoin).toHaveBeenCalledWith({ listingId: 'a', operatorName: 'Ben' });
  });

  it('joins without a question when what ran is over or hidden', async () => {
    window.localStorage.setItem('lumacast.session.operator-name', 'Ben');
    live = {
      slide, contentVisible: false, automationRuns: [{ ...run, endedAt: 5 }],
      timers: { t: { status: 'idle', startedAtMs: null, accumulatedMs: 0 } },
    };
    await openWith(off({ listings }));
    await click(button('Join Sunday'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.sessionJoin).toHaveBeenCalledOnce();
  });

  it('shows why a call failed, without the IPC wrapper, and allows another try', async () => {
    window.localStorage.setItem('lumacast.session.operator-name', 'Ben');
    api.sessionStart.mockRejectedValueOnce(new Error("Error invoking remote method 'cast:sessionStart': Error: The network is not available."));
    await openWith(off());
    await click(button('Start Session'));
    expect(screen.getByRole('alert').textContent).toBe('The network is not available.');
    expect(button('Start Session').disabled).toBe(false);
  });

  it.each([
    ['declined', 'The host declined your request to join'],
    ['ended-by-host', 'The host ended the session'],
    ['host-lost', 'The connection to the host was lost'],
    ['replaced', 'Another machine is hosting this session now'],
    ['failed', 'The session stopped'],
    ['not-joined', 'Could not join the session'],
  ] as const)('explains a session that ended: %s', async (reason, text) => {
    await openWith(off({ lastEnd: { reason, message: 'More detail.' } }));
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText('More detail.')).toBeTruthy();
  });

  it('explains a failed join once, after the joining view was shown', async () => {
    window.localStorage.setItem('lumacast.session.operator-name', 'Ben');
    const listings = [{ id: 'a', name: 'Sunday', hostName: 'Ana', memberCount: 1, compatible: true }];
    const reason = 'That session has ended, or its host can no longer be reached.';
    for (const shown of [true, false]) {
      let fail = (_error: Error) => {};
      api.sessionJoin.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
      await openWith(off({ listings }));
      await click(button('Join Sunday'));
      if (shown) show({ phase: 'joining', sessionName: 'Sunday', hostName: 'Ana', code: null, stage: 'waiting' });
      show(off({ listings, lastEnd: { reason: 'not-joined', message: reason } }));
      await act(async () => fail(new Error(reason)));
      expect(screen.getByText('Could not join the session')).toBeTruthy();
      expect(screen.getAllByText(reason)).toHaveLength(1);
      expect(button('Join Sunday').disabled).toBe(false);
      cleanup();
    }
  });

  it('says nothing after leaving on purpose', async () => {
    const dialog = await openWith(off({ lastEnd: { reason: 'left', message: null } }));
    expect(within(dialog).queryByText(/session stopped|was lost|ended/)).toBeNull();
  });

  it('saves a kept copy, and asks before discarding it', async () => {
    await openWith(off({ keptCopy: { id: 'copy', name: 'Sunday' } }));
    await click(button('Save…'));
    expect(api.sessionSaveCopy).toHaveBeenCalledOnce();
    await click(button('Discard'));
    const confirm = await screen.findByRole('alertdialog', { name: 'Discard the copy of Sunday?' });
    expect(api.sessionDiscardCopy).not.toHaveBeenCalled();
    await click(within(confirm).getByRole('button', { name: 'Discard' }));
    expect(api.sessionDiscardCopy).toHaveBeenCalledOnce();
  });
});

describe('session dialog, joining', () => {
  it('shows the code to compare, then the copy, and cancels', async () => {
    await openWith(joining({ code: null }));
    expect(screen.getByRole('dialog', { name: 'Join Sunday' })).toBeTruthy();
    expect(screen.getByText('Connecting to the host…')).toBeTruthy();
    show(joining());
    expect(screen.getByLabelText('Join code').textContent).toBe('482 913');
    expect(screen.getByText('Waiting for the host…')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('Ana should see the same code.');
    show(joining({ stage: 'copying' }));
    expect(screen.queryByLabelText('Join code')).toBeNull();
    expect(screen.getByText('Copying the project…')).toBeTruthy();
    await click(button('Cancel'));
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });

  it('keeps focus in the dialog when the host’s answer replaces the focused button', async () => {
    const dialog = await openWith(joining());
    button('Cancel').focus();
    show(active({ selfId: 'ben' }));
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });
});

describe('session dialog, active', () => {
  it('lists operators with what they do, telling two of the same name apart', async () => {
    const roster = active().roster;
    await openWith(active({ pendingMedia: 2, roster: {
      ...roster, members: [member('ana', 'Ana', 0), member('ben', 'Ben', 1), member('ben2', 'Ben', 2, false)],
      owners: { show: 'ben', stream: 'ana', automation: 'ana' },
    } }));
    expect(screen.getByRole('dialog', { name: 'Sunday' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '2 operators' })).toBeTruthy();
    expect(screen.getByText('2 operators', { selector: 'button' })).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Ana (you)' })).getByText('Hosting, controls Stream and Automation')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Ben' })).getByText('Controls Show')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Ben (2)' })).getByText('Offline, view only')).toBeTruthy();
    expect(screen.getByText('2 media files left to copy')).toBeTruthy();
  });

  it('lets the host hand a role to someone else', async () => {
    await openWith(active());
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Show' }), { key: 'ArrowDown' });
    const option = within(await screen.findByRole('listbox')).getByRole('option', { name: 'Ben' });
    fireEvent.pointerDown(option);
    await click(option);
    expect(api.sessionAssignRole).toHaveBeenCalledWith({ role: 'show', memberId: 'ben' });
  });

  it('lets anyone else request a role, and shows the wait', async () => {
    await openWith(active({ selfId: 'ben', roleRequests: [{ id: 'r', role: 'stream', memberId: 'ben' }] }, { automation: 'ben' }));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(button('Waiting for Stream').textContent).toBe('Waiting');
    expect(button('Waiting for Stream').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Request Automation' })).toBeNull();
    await click(button('Request Show'));
    expect(api.sessionRequestRole).toHaveBeenCalledWith({ role: 'show' });
  });

  it('allows a join with the chosen roles, and declines one', async () => {
    await openWith(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    expect(screen.getByRole('heading', { name: '1 request to answer' })).toBeTruthy();
    expect(screen.getByLabelText('Code for Dee').textContent).toBe('111 222');
    const roles = screen.getByRole('group', { name: 'What Dee controls' });
    expect(within(roles).getByText('View only')).toBeTruthy();
    fireEvent.click(within(roles).getByRole('checkbox', { name: 'Automation' }));
    fireEvent.click(within(roles).getByRole('checkbox', { name: 'Show' }));
    await click(button('Allow'));
    expect(api.sessionAnswerJoin).toHaveBeenCalledWith({ requestId: 'j', accept: true, roles: ['show', 'automation'] });
    await click(button('Decline'));
    expect(api.sessionAnswerJoin).toHaveBeenLastCalledWith({ requestId: 'j', accept: false, roles: [] });
  });

  it('answers a role request', async () => {
    await openWith(active({ roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(within(screen.getByRole('group', { name: 'Ben wants to control Show' })).getByText('Wants to control Show')).toBeTruthy();
    await click(button('Accept'));
    expect(api.sessionAnswerRole).toHaveBeenCalledWith({ requestId: 'r', accept: true });
    await click(button('Decline'));
    expect(api.sessionAnswerRole).toHaveBeenLastCalledWith({ requestId: 'r', accept: false });
  });

  it('shortens only the name, so what is asked and who is who stay readable', async () => {
    const long = 'Maximiliana Wolfeschlegelsteinhausenbergerdorff Stream Deskx';
    const cut = (row: HTMLElement) => [...row.querySelectorAll('.truncate')].map((part) => [part.textContent, part.getAttribute('title')]);
    await openWith(active({
      joinRequests: [{ id: 'j', name: long, code: '111222' }],
      roleRequests: [{ id: 'r', role: 'show', memberId: 'cy' }],
      roster: { ...active().roster, members: [member('ana', 'Ana', 0), member('ben', long, 1), member('cy', long, 2)] },
    }));
    expect(cut(screen.getByRole('group', { name: `${long} wants to join` }))).toEqual([[long, long]]);
    const row = screen.getByRole('group', { name: `${long} (2) wants to control Show` });
    expect(cut(row)).toEqual([[long, `${long} (2)`]]);
    expect(row.textContent).toBe(`${long} (2)Wants to control ShowDeclineAccept`);
  });

  it.each([
    ['reconnecting', 'Reconnecting to the host…'],
    ['taking-over', 'Taking over from the host…'],
  ] as const)('holds role changes while %s, and still lets the operator leave', async (connection, text) => {
    await openWith(active({ selfId: 'ben', connection }));
    expect(screen.getByText(text)).toBeTruthy();
    expect(button('Request Show').disabled).toBe(true);
    await click(button('Leave'));
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });

  it('asks before the host ends a session others are in', async () => {
    await openWith(active());
    await click(button('End Session'));
    const confirm = await screen.findByRole('alertdialog', { name: 'End this session?' });
    expect(api.sessionLeave).not.toHaveBeenCalled();
    expect(within(confirm).getByText('Everyone else will be disconnected.')).toBeTruthy();
    await click(within(confirm).getByRole('button', { name: 'End Session' }));
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });

  const alone = { ...active().roster, members: [member('ana', 'Ana', 1), member('ben', 'Ben', 0, false)] };

  it('ends a session nobody else is connected to without a question', async () => {
    live = { mediaAssetId: 'm' };
    await openWith(active({ roster: alone }));
    await click(button('End Session'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });

  it('asks a host that took over alone only when ending clears something live', async () => {
    live = { mediaAssetId: 'm' };
    await openWith(active({ epoch: 2, roster: alone }));
    await click(button('End Session'));
    const question = await screen.findByRole('alertdialog', { name: 'End this session?' });
    expect(within(question).getByText('What is live on this machine will be cleared.')).toBeTruthy();
    await click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    live = {};
    await click(button('End Session'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });
});

describe('session notices', () => {
  it('is mounted by the app overlays, which load the dialog only when it is opened', async () => {
    render(<ConfirmProvider><DeferredAppOverlays /><Toaster /></ConfirmProvider>);
    show(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await click(button('Open Session'));
    expect(await screen.findByRole('dialog', { name: 'Sunday' })).toBeTruthy();
  });

  it('brings a request to an operator whose dialog is closed, and opens it', async () => {
    render(<App />);
    show(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    expect(screen.getByText('Dee wants to join')).toBeTruthy();
    await click(button('Open Session'));
    expect(await screen.findByRole('dialog', { name: 'Sunday' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Dee wants to join')).toBeNull());
    expect(within(screen.getByRole('group', { name: 'Dee wants to join' })).getByText('Wants to join')).toBeTruthy();
    expect(button('Allow')).toBeTruthy();
  });

  it('withdraws the notice when the request goes away', async () => {
    render(<App />);
    show(active({ roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(screen.getByText('Ben wants to control Show')).toBeTruthy();
    show(active());
    await waitFor(() => expect(screen.queryByText('Ben wants to control Show')).toBeNull());
  });

  it('does not repeat a request already seen in the dialog', async () => {
    await openWith(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    await act(async () => { closeSessionDialog(); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('Dee wants to join')).toBeNull();
    expect(button('Session, Needs Answer')).toBeTruthy();
  });

  it('says when a role changes hands or a request is not accepted', async () => {
    render(<App />);
    show(active({ selfId: 'ben', roleRequests: [{ id: 'r', role: 'stream', memberId: 'ben' }] }));
    expect(screen.queryByText(/wants to control/)).toBeNull();
    show(active({ selfId: 'ben' }, { show: 'ben' }));
    expect(screen.getByText('You now control Show')).toBeTruthy();
    expect(screen.getByText('Your request to control Stream was not accepted')).toBeTruthy();
    show(active({ selfId: 'ben' }));
    expect(screen.getByText('Ana now controls Show')).toBeTruthy();
  });

  it('says that a request was declined while the dialog is open', async () => {
    await openWith(active({ selfId: 'ben', roleRequests: [{ id: 'r', role: 'stream', memberId: 'ben' }] }));
    show(active({ selfId: 'ben' }));
    expect(screen.getByText('Your request to control Stream was not accepted')).toBeTruthy();
  });

  it('says when this machine takes over, and when a session ends with a kept copy', () => {
    render(<App />);
    show(active({ selfId: 'ben' }));
    show(active({ selfId: 'ben', epoch: 2, roster: { ...active().roster, hostId: 'ben', owners: { show: 'ben', stream: 'ben', automation: 'ben' } } }));
    expect(screen.getByText('You are now hosting the session')).toBeTruthy();
    show(off({ lastEnd: { reason: 'replaced', message: null }, keptCopy: { id: 'copy', name: 'Sunday' } }));
    expect(screen.getByText('Another machine is hosting this session now')).toBeTruthy();
    expect(screen.getByText('A copy of Sunday was kept')).toBeTruthy();
  });

  it('uses the dialog’s numbered names in locks, refusals and notices', () => {
    const roster = { ...active().roster, members: [member('ana', 'Ana', 0), member('ben', 'Alex', 1), member('cy', 'Alex', 2)] };
    const held = active({ roster: { ...roster, owners: { show: 'cy', stream: 'cy', automation: 'ana' } } });
    expect(sessionLockReason(held, 'stream')).toBe('Alex (2) controls Stream');
    render(<App />);
    show(active({ roster }));
    show(held);
    expect(screen.getByText('Alex (2) now controls Show')).toBeTruthy();
    act(() => { admitLive({ type: 'layer.clearAll' }); });
    expect(screen.getByText('Alex (2) controls Show')).toBeTruthy();
  });

  it('says why a shortcut or menu command was refused', () => {
    render(<App />);
    show(active({}, { show: 'ben' }));
    act(() => { expect(admitLive({ type: 'layer.clearAll' })).toBe(false); });
    expect(screen.getByText('Ben controls Show')).toBeTruthy();
  });
});
