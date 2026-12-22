// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteStudioCommand, RemoteStudioState } from '@lumacast/stream-model';
import { Toaster, TooltipProvider } from '@lumacast/ui';
import { RemoteStreamPage } from '../../../packages/stream-studio/src/remote/remote-stream-page';
import type { RemoteCommandResult } from '../../../packages/stream-studio/src/remote/remote-studio-commands';
import type { RemoteStudioFrame } from '../../../packages/stream-studio/src/remote/remote-studio-pictures';

const LONG = 'A very long scene name that never seems to end '.repeat(8).trim();
const studio = (patch: Partial<RemoteStudioState> = {}): RemoteStudioState => ({
  revision: 1, studioMode: true, previewSceneId: 'one', programSceneId: 'two',
  scenes: [
    { id: 'one', name: 'One', sources: [{ id: 'group', name: 'Group', kind: 'group', visible: true, depth: 0 }, { id: 'cam', name: 'Camera', kind: 'camera', visible: false, depth: 1 }] },
    { id: 'two', name: 'Two', sources: [] }, { id: 'long', name: LONG, sources: [] },
  ],
  transition: { type: 'Fade', color: '#000000', durationMs: 300, active: false, types: ['Fade', 'Cut'] }, canTransition: true,
  mixer: [{ sourceId: 'mic', name: 'Mic', volume: 1, muted: false }],
  channels: [
    { id: 'youtube', name: 'YouTube', state: 'off', message: null, startedAtMs: null, canStart: true },
    { id: 'custom', name: 'Custom server', state: 'off', message: null, startedAtMs: null, canStart: false },
    { id: 'recording', name: 'Recording', state: 'on', message: null, startedAtMs: Date.now() - 5000, canStart: true },
    { id: 'replay', name: 'Replay buffer', state: 'on', message: null, startedAtMs: 1, canStart: true, canSave: true },
  ],
  ...patch,
});

const getUserMedia = vi.fn();


const subscribe = (next: (frame: RemoteStudioFrame) => void) => { listeners.add(next); return () => { listeners.delete(next); }; };
const listeners = new Set<(frame: RemoteStudioFrame) => void>();
const show = (view: RemoteStudioFrame['view']) => act(() => { for (const each of listeners) each({ view, data: new Uint8Array([1]) }); });

beforeEach(() => {
  let url = 0;
  Object.assign(URL, { createObjectURL: vi.fn(() => `blob:${url += 1}`), revokeObjectURL: vi.fn() });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, getDisplayMedia: getUserMedia, enumerateDevices: getUserMedia } });
  Reflect.set(window, 'streamApi', new Proxy({}, { get: () => { throw new Error('The remote page used streamApi'); } }));
});
afterEach(() => {
  cleanup(); listeners.clear(); vi.clearAllMocks(); vi.useRealTimers();
  Reflect.deleteProperty(window, 'streamApi'); Reflect.deleteProperty(navigator, 'mediaDevices');
});

function mount(state: RemoteStudioState | null = studio(), lockedReason: string | null = null) {
  const send = vi.fn<(command: RemoteStudioCommand) => Promise<RemoteCommandResult>>(async () => ({ ok: true }));
  const tree = (next: RemoteStudioState | null, reason: string | null) => (
    <TooltipProvider><Toaster /><RemoteStreamPage state={next} lockedReason={reason} lockNotice={<p>{reason}</p>} subscribeToFrames={subscribe} send={send} /></TooltipProvider>
  );
  const view = render(tree(state, lockedReason));
  return { send, view, update: (next: RemoteStudioState | null, reason: string | null = null) => view.rerender(tree(next, reason)) };
}
const openTab = (name: string) => { const tab = screen.getByRole('tab', { name }); fireEvent.mouseDown(tab); fireEvent.click(tab); };

describe('remote Stream page', () => {
  it('waits for the host, then draws its studio without opening any device', () => {
    const { update } = mount(null);
    expect(screen.getByRole('status').textContent).toBe('Opening Stream on the host');
    update(studio());
    expect(screen.getByRole('figure', { name: 'Preview, One' })).toBeTruthy();
    expect(screen.getByRole('figure', { name: 'Program, Two' })).toBeTruthy();
    expect(screen.getAllByTitle(LONG).length).toBeGreaterThan(0);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('sends scenes, transitions and Studio Mode', () => {
    const { send, update } = mount();
    const two = screen.getByRole('button', { name: /^Two/ });
    fireEvent.click(two);
    expect(send).toHaveBeenLastCalledWith({ type: 'chooseScene', sceneId: 'two' });
    fireEvent.doubleClick(two);
    expect(send).toHaveBeenLastCalledWith({ type: 'transition', sceneId: 'two' });
    fireEvent.click(screen.getByRole('button', { name: 'Transition scene' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'transition', sceneId: 'one' });
    fireEvent.click(screen.getByRole('button', { name: 'Studio mode' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'setStudioMode', enabled: false });
    const duration = screen.getByLabelText('Transition duration in milliseconds');
    fireEvent.change(duration, { target: { value: '500' } });
    fireEvent.blur(duration);
    expect(send).toHaveBeenLastCalledWith({ type: 'setTransition', transitionType: 'Fade', color: '#000000', durationMs: 500 });
    send.mockClear();
    update(studio({ studioMode: false }));
    expect(screen.queryByRole('figure', { name: /Preview/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transition scene' })).toBeNull();
    fireEvent.doubleClick(screen.getByRole('button', { name: /^Two/ }));
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'transition' }));
  });

  it('sends the mixer, channels and source visibility', () => {
    const { send } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Mute Mic' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'setMixer', sourceId: 'mic', muted: true });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Mic volume' }), { key: 'ArrowLeft' });
    expect(send).toHaveBeenLastCalledWith({ type: 'setMixer', sourceId: 'mic', volume: expect.closeTo(0.9886, 3) });
    openTab('Channel');
    fireEvent.click(screen.getByRole('button', { name: 'Start YouTube' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'startChannel', channelId: 'youtube' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop Recording' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'stopChannel', channelId: 'recording' });
    fireEvent.click(screen.getByRole('button', { name: 'Save replay' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'saveReplay' });
    expect(screen.getByRole('button', { name: 'Start Custom server' })).toHaveProperty('disabled', true);
    openTab('Sources');
    fireEvent.click(screen.getByRole('button', { name: 'Show Camera' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'setSourceVisible', sceneId: 'one', sourceId: 'cam', visible: true });
  });

  it('shows who controls Stream and sends nothing while locked', () => {
    const { send } = mount(studio(), 'Alex controls Stream');
    expect(screen.getByText('Alex controls Stream')).toBeTruthy();
    const press = () => { for (const button of screen.getAllByRole('button')) { fireEvent.click(button); fireEvent.doubleClick(button); } };
    press();
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowLeft' });
    openTab('Channel');
    press();
    openTab('Sources');
    press();
    expect(send).not.toHaveBeenCalled();
  });

  it('says why a command failed', async () => {
    const { send } = mount();
    send.mockResolvedValueOnce({ ok: false, reason: 'A transition is already running' });
    fireEvent.click(screen.getByRole('button', { name: 'Transition scene' }));
    expect(await screen.findByText('A transition is already running')).toBeTruthy();
    send.mockRejectedValueOnce(new Error('ipc'));
    fireEvent.click(screen.getByRole('button', { name: 'Transition scene' }));
    expect(await screen.findByText('The host did not answer')).toBeTruthy();
  });

  it('shows each picture in its own monitor, marks a stopped one, and frees them', () => {
    vi.useFakeTimers();
    const { view } = mount();
    const program = within(screen.getByRole('figure', { name: 'Program, Two' }));
    show('program');
    expect(program.queryByRole('status')).toBeNull();
    expect(within(screen.getByRole('figure', { name: 'Preview, One' })).queryByText('Picture paused')).toBeNull();
    show('program');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    act(() => { vi.advanceTimersByTime(3100); });
    expect(program.getByText('Picture paused')).toBeTruthy();
    show('program');
    expect(program.queryByText('Picture paused')).toBeNull();
    view.unmount();
    expect(listeners.size).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it('sends a dragged fader at most ten times a second and ends on the last value', async () => {
    vi.useFakeTimers();
    const { send } = mount();
    const slider = screen.getByRole('slider', { name: 'Mic volume' });
    for (let step = 0; step < 20; step += 1) fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({ type: 'setMixer', sourceId: 'mic', volume: expect.closeTo(10 ** (-2 / 20), 3) });
  });
});
