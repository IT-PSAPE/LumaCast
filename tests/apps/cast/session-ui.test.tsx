// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_OFF, type SessionLiveState, type SessionPerson, type SessionState } from '@lumacast/protocol';
import { ConfirmProvider, OverlayStackProvider, Toaster } from '@lumacast/ui';
import { useLivePort, type LivePortName } from '@renderer/contexts/session/live-ports';
import { admitLive, sessionLockReason, useSessionStore } from '@renderer/contexts/session/session-store';
import { closeSessionPopover, openSessionPopover } from '@renderer/contexts/session-popover-context';
import { DeferredAppOverlays } from '@renderer/application/deferred-app-overlays';
import { SessionNotices, SessionPopover } from '@renderer/features/session';

const api = vi.hoisted(() => ({
  sessionDiscover: vi.fn(async () => ({ name: 'Ana', id: 'AN7K 42QF' })), sessionSetName: vi.fn(async (_input: object) => {}), sessionStart: vi.fn(async (_input: object) => {}), sessionJoin: vi.fn(async (_input: object) => {}),
  sessionLeave: vi.fn(async () => {}), sessionContinueWithout: vi.fn(async (_input: object) => {}), sessionAnswerJoin: vi.fn(async (_input: object) => {}), sessionAssignRole: vi.fn(async (_input: object) => {}),
  sessionInvite: vi.fn(async (_input: object) => {}), sessionCancelInvite: vi.fn(async (_input: object) => {}), sessionDeclineInvite: vi.fn(async (_input: object) => {}),
  sessionRequestRole: vi.fn(async (_input: object) => {}), sessionAnswerRole: vi.fn(async (_input: object) => {}),
  sessionSaveCopy: vi.fn(async () => true), sessionDiscardCopy: vi.fn(async () => {}), sessionSendLive: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: api,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const settings = vi.hoisted(() => ({ setSettingsTab: vi.fn(), setWorkbenchMode: vi.fn() }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ actions: settings }) }));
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
    connection: 'connected', joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0, ...patch,
  };
}
const off = (patch: Partial<Off> = {}): Off => ({ phase: 'off', listings: [], people: [], invites: [], lastEnd: null, keptCopy: null, ...patch });
const listings = [
  { id: 'a', name: 'Sunday', hostName: 'Ana', memberCount: 3, compatible: true },
  { id: 'b', name: 'Youth', hostName: 'Cy', memberCount: 1, compatible: false },
];
const person = (id: string, name: string, accountId: string, status: SessionPerson['status'] = 'available'): SessionPerson => ({ id, name, accountId, status });
const people = [person('ben', 'Ben', 'BEN7 42QF'), person('beth', 'Bethany', 'BETH 9999'), person('bev', 'Beverly', 'BEV2 1111', 'in-session')];
const invite = { id: 'i', listingId: 'a', sessionName: 'Sunday', hostName: 'Ana' };
const joining = (patch: Partial<Extract<SessionState, { phase: 'joining' }>> = {}): SessionState => (
  { phase: 'joining', listingId: 'a', listings, sessionName: 'Sunday', hostName: 'Ana', code: '482913', stage: 'waiting', ...patch }
);
const show = (session: SessionState) => act(() => { useSessionStore.setState({ session }); });

let live: Partial<SessionLiveState> = {};
/** Stands in for a provider that holds something live. */
function Live({ name }: { name: LivePortName }) {
  useLivePort(name, { read: () => (name === 'playback' ? live : {}), apply: () => {} });
  return null;
}

function App() {
  return (
    <OverlayStackProvider><ConfirmProvider>
      {(['navigation', 'slide', 'playback', 'timers', 'schedules', 'automation'] as const).map((name) => <Live key={name} name={name} />)}
      <SessionPopover />
      <SessionNotices />
      <Toaster />
    </ConfirmProvider></OverlayStackProvider>
  );
}
async function openWith(session: SessionState) {
  useSessionStore.setState({ session });
  openSessionPopover();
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
  closeSessionPopover();
  live = {};
});
afterEach(async () => {
  show(SESSION_OFF);
  act(() => { for (const dismiss of screen.queryAllByRole('button', { name: /dismiss/i })) fireEvent.click(dismiss); });
  await waitFor(() => expect(screen.queryAllByRole('button', { name: /^(Open Session|Accept|Dismiss)$/ })).toHaveLength(0));
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

const group = (name: string) => within(screen.getByRole('group', { name }));
const sections = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);

describe('session button', () => {
  it('says what state the session is in', () => {
    render(<App />);
    expect(button('Session')).toBeTruthy();
    show(joining());
    expect(button('Session, Joining…')).toBeTruthy();
    show(active());
    expect(button('Session, 3 operators')).toBeTruthy();
    show(active({ roster: { ...active().roster, members: [member('ana', 'Ana', 0), member('ben', 'Ben', 1, false)] } }));
    expect(button('Session, 1 operator')).toBeTruthy();
    show(active({ connection: 'reconnecting', selfId: 'ben' }));
    expect(button('Session, Reconnecting…')).toBeTruthy();
    show(active({ connection: 'taking-over', selfId: 'ben' }));
    expect(button('Session, Taking Over…')).toBeTruthy();
    show(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    expect(button('Session, Needs Answer')).toBeTruthy();
    show(off({ invites: [invite] }));
    expect(button('Session, Needs Answer')).toBeTruthy();
  });

  it('does not ask for an answer to this operator’s own request', () => {
    render(<App />);
    show(active({ selfId: 'ben', roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(button('Session, 3 operators')).toBeTruthy();
  });

  it('opens the pop-over, and Escape closes it and returns focus', async () => {
    render(<App />);
    const trigger = button('Session');
    trigger.focus();
    await click(trigger);
    await screen.findByRole('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('leads to the account in Settings', async () => {
    await openWith(off());
    await click(button('Open Account settings'));
    expect(settings.setSettingsTab).toHaveBeenCalledWith('account');
    expect(settings.setWorkbenchMode).toHaveBeenCalledWith('settings');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('session pop-over, not in a session', () => {
  it('looks for sessions, and starts one under the account’s name', async () => {
    await openWith(off());
    expect(api.sessionDiscover).toHaveBeenCalledOnce();
    expect(screen.getByText('Looking for sessions…')).toBeTruthy();
    await click(button('Start Session'));
    expect(api.sessionStart).toHaveBeenCalledWith({ name: 'Ana’s Session' });
  });

  it('carries over the name given before there was an account', async () => {
    window.localStorage.setItem('lumacast.session.operator-name', ' Dana ');
    await openWith(off());
    expect(api.sessionSetName).toHaveBeenCalledExactlyOnceWith({ name: 'Dana' });
    expect(window.localStorage.getItem('lumacast.session.operator-name')).toBeNull();
  });

  it('joins a nearby session, and names one that cannot be joined', async () => {
    await openWith(off({ listings }));
    expect(screen.queryByText('Looking for sessions…')).toBeNull();
    expect(group('Sunday').getByText('3 operators')).toBeTruthy();
    expect(group('Youth').getByText('Uses a different version of LumaCast')).toBeTruthy();
    expect(button('Join Youth').disabled).toBe(true);
    await click(button('Join Sunday'));
    expect(api.sessionJoin).toHaveBeenCalledWith({ listingId: 'a' });
  });

  const transport = (assetId: string | null) => ({ assetId, playing: false, loop: true, muted: false, volume: 1, positionSeconds: 0, sampledAtMs: 0 });
  const slide = { itemRef: { type: 'lyric' as const, id: 'song' }, slideId: 'a', playlistEntryId: null };
  const run = { runId: 'r', automationId: 'x', startedAt: 0, outcome: null, steps: {}, paths: {} };

  it.each<[string, Partial<SessionLiveState>]>([
    ['a slide', { slide }], ['media', { mediaAssetId: 'm' }], ['a stage', { stageId: 's' }],
    ['audio', { audio: transport('m') }], ['video', { video: transport('m') }],
    ['a timer', { timers: { t: { status: 'paused', startedAtMs: null, accumulatedMs: 5 } } }],
    ['an automation', { automationRuns: [{ ...run, endedAt: null }] }],
  ])('asks before joining replaces %s that is live', async (_what, state) => {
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
    expect(api.sessionJoin).toHaveBeenCalledWith({ listingId: 'a' });
  });

  it('joins without a question when what ran is over or hidden', async () => {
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

  it('explains a failed join once', async () => {
    const reason = 'That session has ended, or its host can no longer be reached.';
    let fail = (_error: Error) => {};
    api.sessionJoin.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await openWith(off({ listings }));
    await click(button('Join Sunday'));
    show(joining());
    show(off({ listings, lastEnd: { reason: 'not-joined', message: reason } }));
    await act(async () => fail(new Error(reason)));
    expect(screen.getByText('Could not join the session')).toBeTruthy();
    expect(screen.getAllByText(reason)).toHaveLength(1);
    expect(button('Join Sunday').disabled).toBe(false);
  });

  it('says nothing after leaving on purpose', async () => {
    const popover = await openWith(off({ lastEnd: { reason: 'left', message: null } }));
    expect(within(popover).queryByText(/session stopped|was lost|ended/)).toBeNull();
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

  it('answers an invite, above the sessions nearby', async () => {
    await openWith(off({ listings, invites: [invite], keptCopy: { id: 'copy', name: 'Easter' } }));
    expect(sections()).toEqual(['Invites', 'Copy', 'Nearby']);
    const row = group('Sunday');
    expect(row.getByText('From Ana')).toBeTruthy();
    expect(group('Youth')).toBeTruthy();
    await click(row.getByRole('button', { name: 'Decline' }));
    expect(api.sessionDeclineInvite).toHaveBeenCalledWith({ inviteId: 'i' });
    await click(row.getByRole('button', { name: 'Accept' }));
    expect(api.sessionJoin).toHaveBeenCalledWith({ listingId: 'a' });
  });

  it('waits in the list for the host, then for the copy, and cancels', async () => {
    await openWith(joining());
    expect(group('Sunday').getByText('Waiting for Ana')).toBeTruthy();
    expect(screen.queryByText(/482/)).toBeNull();
    expect(button('Start Session').disabled).toBe(true);
    show(joining({ stage: 'copying', listings: [] }));
    expect(group('Sunday').getByText('Copying the project…')).toBeTruthy();
    await click(button('Cancel'));
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });

  it('can cancel while the call that asked to join is still under way', async () => {
    api.sessionJoin.mockImplementationOnce(() => new Promise(() => {}));
    await openWith(off({ listings }));
    await click(button('Join Sunday'));
    show(joining());
    await click(button('Cancel'));
    expect(api.sessionLeave).toHaveBeenCalledOnce();
  });
});

describe('inviting', () => {
  const field = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Invite by name or ID' });
  const type = async (value: string) => { await act(async () => { fireEvent.input(field(), { target: { value }, inputType: 'insertText' }); }); };
  const pick = async (value: string) => {
    await type(value);
    await screen.findByRole('listbox');
    await act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }); });
  };

  it('always shows its controls, and only offers to invite once somebody is picked', async () => {
    await openWith(off({ people }));
    expect(button('Access for everyone invited: View only')).toBeTruthy();
    expect(button('Invite').disabled).toBe(true);
    await pick('Ben');
    expect(button('Remove Ben')).toBeTruthy();
    expect(button('Invite').disabled).toBe(false);
    await click(button('Remove Ben'));
    expect(button('Invite').disabled).toBe(true);
  });

  it('finds people by name or by ID, and not somebody in another session', async () => {
    await openWith(off({ people }));
    await type('be');
    const options = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['BenOn this network', 'BethanyOn this network', 'BeverlyIn another session']);
    expect(options[2]!.getAttribute('aria-disabled')).toBe('true');
    await pick('beth9999');
    expect(button('Remove Bethany')).toBeTruthy();
    await type('zed');
    expect(await screen.findByText('Nobody on this network by that name or ID')).toBeTruthy();
  });

  it('starts a session for the people picked, all with the same access', async () => {
    await openWith(off({ people }));
    await pick('Ben');
    await pick('Beth');
    await click(button('Access for everyone invited: View only'));
    await click(await screen.findByRole('menuitemcheckbox', { name: 'Stream' }));
    await click(screen.getByRole('menuitemcheckbox', { name: 'Show' }));
    expect(button('Access for everyone invited: Show, Stream')).toBeTruthy();
    await click(button('Invite'));
    expect(api.sessionStart).toHaveBeenCalledWith({ name: 'Ana’s Session' });
    expect(api.sessionInvite).toHaveBeenCalledWith({ personIds: ['ben', 'beth'], roles: ['show', 'stream'] });
    expect(api.sessionStart.mock.invocationCallOrder[0]).toBeLessThan(api.sessionInvite.mock.invocationCallOrder[0]!);
    expect(screen.queryByRole('button', { name: 'Remove Ben' })).toBeNull();
    expect(button('Access for everyone invited: View only')).toBeTruthy();
  });

  it('invites into the session that is running, and keeps the tags when it fails', async () => {
    api.sessionInvite.mockRejectedValueOnce(new Error('Dee is in a session already.'));
    await openWith(active({ people: [person('dee', 'Dee', 'DEE2 1111')] }));
    await pick('Dee');
    await click(button('Invite'));
    expect(api.sessionStart).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Dee is in a session already.');
    expect(button('Remove Dee')).toBeTruthy();
  });

  it('keeps the tags when Escape closes the pop-over’s list', async () => {
    await openWith(off({ people }));
    await pick('Ben');
    await type('be');
    await screen.findByRole('listbox');
    await act(async () => { fireEvent.keyDown(field(), { key: 'Escape' }); });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(button('Remove Ben')).toBeTruthy();
  });

  it('lists who has been invited, and takes an invite back', async () => {
    await openWith(active({
      people: [person('dee', 'Dee', 'DEE2 1111')],
      invitations: [{ personId: 'dee', name: 'Dee', status: 'waiting' }, { personId: 'eve', name: 'Eve', status: 'declined' }],
    }));
    expect(group('Dee').getByText('Invited')).toBeTruthy();
    expect(group('Eve').getByText('Declined the invite')).toBeTruthy();
    await type('Dee');
    expect(await screen.findByText('Nobody on this network by that name or ID')).toBeTruthy();
    await act(async () => { fireEvent.keyDown(field(), { key: 'Escape' }); });
    await click(await screen.findByRole('button', { name: 'Cancel the invite for Dee' }));
    expect(api.sessionCancelInvite).toHaveBeenCalledWith({ personId: 'dee' });
  });

  it('is for the host only', async () => {
    await openWith(active({ selfId: 'ben' }));
    expect(screen.queryByRole('group', { name: 'Invite' })).toBeNull();
  });
});

describe('session pop-over, in a session', () => {
  it('tells the host who is who, two of the same name apart', async () => {
    const roster = active().roster;
    await openWith(active({ pendingMedia: 2, roster: {
      ...roster, members: [member('ana', 'Ana', 0), member('ben', 'Ben', 1), member('ben2', 'Ben', 2, false)],
      owners: { show: 'ben', stream: 'ana', automation: 'ana' },
    } }));
    expect(screen.getByRole('heading', { name: 'Sunday' })).toBeTruthy();
    expect(sections()).toEqual(['Operators']);
    expect(group('Ana (you)').getByText('Host')).toBeTruthy();
    expect(group('Ana (you)').getByText('Stream, Automation')).toBeTruthy();
    expect(group('Ben').getByText('Operator')).toBeTruthy();
    expect(group('Ben').getByText('Show')).toBeTruthy();
    expect(group('Ben (2)').getByText('Offline')).toBeTruthy();
    expect(group('Ben (2)').getByText('View only')).toBeTruthy();
    expect(screen.getByText('2 media files left to copy')).toBeTruthy();
  });

  it('lets the host give somebody several controls, and take one back', async () => {
    await openWith(active({}, { stream: 'ben' }));
    await click(button('What Ben controls: Stream'));
    await click(await screen.findByRole('menuitemcheckbox', { name: 'Show' }));
    expect(api.sessionAssignRole).toHaveBeenLastCalledWith({ role: 'show', memberId: 'ben' });
    await click(screen.getByRole('menuitemcheckbox', { name: 'Stream' }));
    expect(api.sessionAssignRole).toHaveBeenLastCalledWith({ role: 'stream', memberId: 'ana' });
  });

  it('does not let the host leave a control with nobody', async () => {
    await openWith(active({}, { stream: 'ben' }));
    await click(button('What Ana controls: Show, Automation'));
    const own = await screen.findByRole('menuitemcheckbox', { name: 'Show' });
    expect(own.getAttribute('aria-disabled') ?? String((own as HTMLButtonElement).disabled)).toBe('true');
    await click(screen.getByRole('menuitemcheckbox', { name: 'Stream' }));
    expect(api.sessionAssignRole).toHaveBeenCalledWith({ role: 'stream', memberId: 'ana' });
  });

  it('shows a guest the same rows for everybody, with a request on their own', async () => {
    await openWith(active({ selfId: 'ben' }, { automation: 'cy' }));
    expect(group('Ana').getByText('Host, controls Show and Stream')).toBeTruthy();
    expect(group('Ben (you)').getByText('Viewer')).toBeTruthy();
    expect(group('Cy').getByText('Operator, controls Automation')).toBeTruthy();
    expect(group('Ana').queryByRole('button')).toBeNull();
    expect(group('Cy').queryByRole('button')).toBeNull();
    await click(button('Request'));
    await click(await screen.findByRole('menuitem', { name: 'Show' }));
    expect(api.sessionRequestRole).toHaveBeenCalledWith({ role: 'show' });
    show(active({ selfId: 'ben', roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(group('Ana').getByText('Host, controls everything')).toBeTruthy();
    expect(group('Ben (you)').getByText('Viewer, asked for Show')).toBeTruthy();
    expect(button('Waiting').disabled).toBe(true);
  });

  it('lets somebody in as a viewer, and turns somebody away', async () => {
    await openWith(active({ joinRequests: [{ id: 'j', name: 'Dee', code: '111222' }] }));
    expect(group('Dee wants to join').getByText('Wants to join')).toBeTruthy();
    expect(screen.queryByText(/111/)).toBeNull();
    await click(button('Accept'));
    expect(api.sessionAnswerJoin).toHaveBeenCalledWith({ requestId: 'j', accept: true, roles: [] });
    await click(button('Decline'));
    expect(api.sessionAnswerJoin).toHaveBeenLastCalledWith({ requestId: 'j', accept: false, roles: [] });
  });

  it('answers a request for control in that person’s row', async () => {
    await openWith(active({ roleRequests: [{ id: 'r', role: 'automation', memberId: 'ben' }] }));
    expect(group('Ben').getByText('Viewer, wants Automation')).toBeTruthy();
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
    const row = screen.getByRole('group', { name: `${long} (2)` });
    expect(cut(row)).toEqual([[long, `${long} (2)`]]);
    expect(row.textContent).toBe(`${long} (2)Viewer, wants ShowDeclineAccept`);
  });

  it.each([
    ['reconnecting', 'Reconnecting to the host…'],
    ['taking-over', 'Taking over from the host…'],
  ] as const)('holds requests while %s, and still lets the operator leave', async (connection, text) => {
    await openWith(active({ selfId: 'ben', connection }));
    expect(screen.getByText(text)).toBeTruthy();
    expect(button('Request').disabled).toBe(true);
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
  const dee = { id: 'j', name: 'Dee', code: '111222' };

  it('is mounted by the app overlays', async () => {
    render(<ConfirmProvider><DeferredAppOverlays /><Toaster /></ConfirmProvider>);
    show(active({ joinRequests: [dee] }));
    expect(screen.getByText('Dee wants to join')).toBeTruthy();
  });

  it('lets somebody in from the notice, and shows them in the pop-over', async () => {
    render(<App />);
    show(active({ joinRequests: [dee] }));
    await click(button('Accept'));
    expect(api.sessionAnswerJoin).toHaveBeenCalledWith({ requestId: 'j', accept: true, roles: [] });
    expect(await screen.findByRole('dialog')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Dee wants to join')).toBeNull());
  });

  it('turns somebody away from the notice, and says why an answer failed', async () => {
    api.sessionAnswerJoin.mockRejectedValueOnce(new Error('The session is full.'));
    render(<App />);
    show(active({ joinRequests: [dee] }));
    await click(button('Decline'));
    expect(api.sessionAnswerJoin).toHaveBeenCalledWith({ requestId: 'j', accept: false, roles: [] });
    expect(screen.getByText('The session is full.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('answers a request for control in the notice', async () => {
    render(<App />);
    show(active({ roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(screen.getByText('Ben wants to control Show')).toBeTruthy();
    await click(button('Accept'));
    expect(api.sessionAnswerRole).toHaveBeenCalledWith({ requestId: 'r', accept: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('joins from an invite, asking first when something is live', async () => {
    live = { mediaAssetId: 'm' };
    render(<App />);
    show(off({ listings, invites: [invite] }));
    expect(screen.getByText('Ana invited you to join')).toBeTruthy();
    await click(button('Accept'));
    expect(api.sessionJoin).not.toHaveBeenCalled();
    await click(within(await screen.findByRole('alertdialog', { name: 'Join Sunday?' })).getByRole('button', { name: 'Join' }));
    expect(api.sessionJoin).toHaveBeenCalledWith({ listingId: 'a' });
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('declines an invite from the notice', async () => {
    render(<App />);
    show(off({ listings, invites: [invite] }));
    await click(button('Decline'));
    expect(api.sessionDeclineInvite).toHaveBeenCalledWith({ inviteId: 'i' });
    await waitFor(() => expect(screen.queryByText('Ana invited you to join')).toBeNull());
  });

  it('withdraws the notice when the request goes away', async () => {
    render(<App />);
    show(active({ roleRequests: [{ id: 'r', role: 'show', memberId: 'ben' }] }));
    expect(screen.getByText('Ben wants to control Show')).toBeTruthy();
    show(active());
    await waitFor(() => expect(screen.queryByText('Ben wants to control Show')).toBeNull());
  });

  it('does not repeat a request already seen in the pop-over', async () => {
    await openWith(active({ joinRequests: [dee] }));
    await act(async () => { closeSessionPopover(); });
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

  it('says that a request was declined while the pop-over is open', async () => {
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

  it('uses the pop-over’s numbered names in locks, refusals and notices', () => {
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

describe('a member that lets nobody back in', () => {
  const keptOut = (newerCopies: string[] = []) => active({ selfId: 'cy', connection: 'reconnecting', keptOutBy: { memberId: 'ben', newerCopies } });

  it('can be passed over once it is offered, after saying what is lost', async () => {
    await openWith(active({ selfId: 'cy', connection: 'reconnecting' }));
    expect(screen.queryByRole('button', { name: /^Continue Without/ })).toBeNull();
    show(keptOut(['ana']));
    await click(button('Continue Without Ben'));
    expect(await screen.findByText('Ben has not let this computer back in. Changes that only Ben and Ana made will not be in the session.')).toBeTruthy();
    expect(api.sessionContinueWithout).not.toHaveBeenCalled();
    await click(button('Continue'));
    expect(api.sessionContinueWithout).toHaveBeenCalledExactlyOnceWith({ memberId: 'ben' });
  });

  it('is announced to somebody who is not looking, until it is over', async () => {
    render(<App />);
    show(keptOut());
    expect(await screen.findByText('Ben has not let this computer back in')).toBeTruthy();
    show(active({ selfId: 'cy' }));
    await waitFor(() => expect(screen.queryByText('Ben has not let this computer back in')).toBeNull());
  });

  it('is told that its own copy was kept, even with the pop-over open', async () => {
    render(<App />);
    show(active({ selfId: 'ben' }));
    show(active({ selfId: 'ben', roster: { ...active().roster, hostId: 'ben' } }));
    expect(await screen.findByText('You are now hosting the session')).toBeTruthy();
    show(active({ selfId: 'ben', connection: 'reconnecting' }));
    await waitFor(() => expect(screen.queryByText('You are now hosting the session')).toBeNull());
    act(() => openSessionPopover());
    show(active({ selfId: 'ben', connection: 'reconnecting', keptCopy: { id: 'copy', name: 'Sunday' } }));
    expect(await screen.findByText('Your copy of Sunday was kept. You can save it after you leave.')).toBeTruthy();
    expect(screen.getByText('Ana is hosting the session now')).toBeTruthy();
  });

  it('tells whoever started the session that somebody else hosts now', async () => {
    render(<App />);
    show(active());
    show(active({ connection: 'reconnecting', roster: { ...active().roster, hostId: 'ben' } }));
    expect(await screen.findByText('Ben is hosting the session now')).toBeTruthy();
    expect(screen.getByText('Your own library keeps the project as you had it.')).toBeTruthy();
  });
});
