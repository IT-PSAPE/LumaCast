// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_STREAM_GLOBAL_HOTKEYS, type StreamShortcutProfile } from '@lumacast/stream-model';
import { SystemShortcuts } from '@renderer/screens/settings/system-shortcuts';
import { applyShortcutChanges, loadStreamShortcuts, setStreamBindings, useNativeShortcuts } from '@renderer/runtime/native-shortcuts';
import { installShortcutPreflight } from '@renderer/application/shortcut-preflight';
import { createStreamShortcutRelay } from '@renderer/application/stream/stream-shortcut-relay';

const profile: StreamShortcutProfile = {
  activeCollectionId: 'collection', activeProfileId: 'profile', hotkeys: DEFAULT_STREAM_GLOBAL_HOTKEYS,
  sceneSwitchHotkeys: { scene: 'Control+Shift+F8' }, sourceVisibilityHotkeys: {},
  scenes: [{ id: 'scene', name: 'Intro', sources: [{ id: 'source', name: 'Title', audio: false }] }],
};
const register = vi.fn(async (_keys: Record<string, string>) => {});
const capture = vi.fn(async (_active: boolean) => {});
const save = vi.fn(async (current: StreamShortcutProfile) => current);
const savedKey = 'lumacast.output-shortcuts.v1';

beforeEach(() => {
  vi.clearAllMocks();
  Reflect.set(window, 'castApi', { platform: 'darwin', setOutputShortcuts: register, setShortcutCapture: capture });
  useNativeShortcuts.setState(useNativeShortcuts.getInitialState());
  setStreamBindings(profile, save);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(window, 'castApi');
  localStorage.removeItem(savedKey);
});

it('suspends global dispatch, rejects conflicts by name, and applies a new output binding only on request', async () => {
  render(<SystemShortcuts />);
  const field = screen.getByLabelText('Toggle Audience shortcut') as HTMLInputElement;
  act(() => field.focus());
  expect(capture).toHaveBeenCalledWith(true);
  fireEvent.keyDown(field, { key: 'd', metaKey: true });
  expect(screen.getByRole('alert').textContent).toMatch(/Cmd\+D.*reserved by LumaCast/);
  fireEvent.keyUp(field, { key: 'd' });
  fireEvent.keyDown(field, { key: 'F8', ctrlKey: true, shiftKey: true });
  expect(screen.getByRole('alert').textContent).toContain('Switch to Intro');
  fireEvent.keyUp(field, { key: 'F8' });
  fireEvent.keyDown(field, { key: 'F7', ctrlKey: true, shiftKey: true });
  fireEvent.keyUp(field, { key: 'F7' });
  expect(field.value).toEqual('Ctrl+Shift+F7');
  expect(capture).toHaveBeenLastCalledWith(false);
  expect(register).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Apply shortcuts' }));
  await screen.findByText('Applied');
  expect(JSON.parse(localStorage.getItem(savedKey)!)).toEqual({ audience: 'Control+Shift+F7' });
  expect(save).not.toHaveBeenCalled();
  act(() => field.focus());
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(field.value).toEqual('Ctrl+Shift+F7');
  act(() => field.focus());
  fireEvent.keyDown(field, { key: 'Backspace' });
  fireEvent.click(screen.getByRole('button', { name: 'Apply shortcuts' }));
  await waitFor(() => expect(localStorage.getItem(savedKey)).toBeNull());
});

it('restores the previous output if Stream registration fails', async () => {
  useNativeShortcuts.setState({ outputs: { stage: 'Control+Shift+F7' } });
  save.mockRejectedValueOnce(new Error('Shortcut busy'));
  await expect(applyShortcutChanges({ audience: 'Control+Shift+F6' }, profile)).rejects.toThrow('Shortcut busy');
  expect(register).toHaveBeenLastCalledWith({ stage: 'Control+Shift+F7' });
  expect(useNativeShortcuts.getState().outputs).toEqual({ stage: 'Control+Shift+F7' });
});

it('releases outgoing chords for a two-way swap and rolls back a refused transfer', async () => {
  const previous = { stage: 'Control+Shift+F7' };
  const next = { stage: 'Control+Shift+F8' };
  const changed = { ...profile, sceneSwitchHotkeys: { scene: previous.stage } };
  useNativeShortcuts.setState({ outputs: previous });
  register.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('OS refused'));
  await expect(applyShortcutChanges(next, changed)).rejects.toThrow('OS refused');
  expect(register.mock.calls.map(([keys]) => keys)).toEqual([{}, next, previous]);
  expect(save.mock.calls.map(([value]) => value)).toEqual([changed, profile]);
  expect(useNativeShortcuts.getState().profile).toBe(profile);
  await applyShortcutChanges(next, changed);
  expect(useNativeShortcuts.getState().profile).toBe(changed);
  expect(useNativeShortcuts.getState().outputs).toEqual(next);
});

it('delivers a cold Stream press just once and never replays cancelled or stale presses', () => {
  vi.useFakeTimers();
  const start = vi.fn();
  const receive = vi.fn();
  const relay = createStreamShortcutRelay(start);
  relay.receive('toggleRecording');
  relay.receive('toggleRecording');
  expect(start).toHaveBeenCalledTimes(1);
  relay.subscribe(receive)();
  expect(receive).toHaveBeenCalledExactlyOnceWith('toggleRecording');
  relay.receive('toggleRecording');
  vi.advanceTimersByTime(5001);
  relay.subscribe(receive)();
  relay.receive('toggleRecording');
  relay.cancel();
  relay.subscribe(receive);
  useNativeShortcuts.setState({ capturing: true });
  relay.receive('toggleStreaming');
  expect(receive).toHaveBeenCalledTimes(1);
});

it('waits for the saved destinations before deciding whether to open streaming setup', () => {
  const receive = vi.fn();
  const relay = createStreamShortcutRelay(vi.fn());
  relay.receive('toggleStreaming');
  relay.subscribe(receive);
  expect(receive).not.toHaveBeenCalled();
  relay.setDestinationsReady(true);
  relay.setDestinationsReady(true);
  expect(receive).toHaveBeenCalledExactlyOnceWith('toggleStreaming');
});

it('can replace a Stream binding that became unavailable during capture before retrying restoration', async () => {
  useNativeShortcuts.setState({ captureError: 'Stream shortcut is in use.' });
  const changed = { ...profile, sceneSwitchHotkeys: {} };
  await applyShortcutChanges({}, changed);
  expect(save).toHaveBeenCalledWith(changed);
  expect(register).not.toHaveBeenCalled();
  expect(capture).toHaveBeenCalledWith(false);
  expect(useNativeShortcuts.getState().captureError).toBe('');
});

it('cancels the failed start and lets the next streaming press retry the settings load', () => {
  const receive = vi.fn();
  const retry = vi.fn();
  const relay = createStreamShortcutRelay(vi.fn());
  relay.subscribe(receive);
  relay.receive('toggleStreaming');
  relay.setDestinationsReady(false, retry);
  relay.receive('toggleStreaming');
  expect(retry).toHaveBeenCalledOnce();
  expect(receive).not.toHaveBeenCalled();
  relay.setDestinationsReady(true);
  expect(receive).toHaveBeenCalledExactlyOnceWith('toggleStreaming');
});

it('releases the new output before rolling a swap back after a storage failure', async () => {
  const outputs = { audience: 'Control+Shift+F7' };
  const swapped = { audience: 'Control+Shift+F8' };
  useNativeShortcuts.setState({ outputs });
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Disk full'); });
  try {
    const updated = { ...profile, sceneSwitchHotkeys: { scene: outputs.audience } };
    await expect(applyShortcutChanges(swapped, updated)).rejects.toThrow('Disk full');
    expect(register.mock.calls.map(([keys]) => keys)).toEqual([{}, swapped, {}, outputs]);
    expect(register.mock.invocationCallOrder[2]).toBeLessThan(save.mock.invocationCallOrder[1]);
    expect(save.mock.invocationCallOrder[1]).toBeLessThan(register.mock.invocationCallOrder[3]);
    expect(useNativeShortcuts.getState().profile).toBe(profile);
    expect(useNativeShortcuts.getState().outputs).toEqual(outputs);
  } finally { write.mockRestore(); }
});

it('reads only explicit bindings for imported scene and source IDs', () => {
  setStreamBindings({
    ...profile, scenes: [{ id: 'constructor', name: 'Intro', sources: [{ id: '__proto__', name: 'Title', audio: false }] }],
  }, save);
  render(<SystemShortcuts />);
  expect((screen.getByLabelText('Switch to Intro shortcut') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Intro · Show / hide Title shortcut') as HTMLInputElement).value).toBe('');
});

it('retries a failed Stream profile read from Shortcuts without opening Studio', async () => {
  useNativeShortcuts.setState({ profile: null, saveProfile: null });
  const prepare = vi.fn(async () => profile).mockRejectedValueOnce(new Error('Profile read failed'));
  const disconnect = loadStreamShortcuts(prepare);
  render(<SystemShortcuts />);
  expect((await screen.findByRole('alert')).textContent).toContain('Profile read failed');
  fireEvent.click(screen.getByRole('button', { name: 'Retry Stream shortcuts' }));
  await screen.findByLabelText('Start / stop streaming shortcut');
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
  act(disconnect);
});

it('identifies single reserved keys and rejects a two-letter shortcut as a whole', () => {
  const dispose = installShortcutPreflight();
  try {
    useNativeShortcuts.setState({ outputs: { audience: 'Control+Shift+F7' } });
    render(<SystemShortcuts />);
    const field = screen.getByLabelText('Toggle Audience shortcut') as HTMLInputElement;
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'q' });
    expect(screen.getByRole('alert').textContent).toContain('Cmd, Ctrl or Option');
    expect(field.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.keyUp(field, { key: 'q' });
    fireEvent.keyDown(field, { key: 'w', metaKey: true });
    expect(screen.getByRole('alert').textContent).toMatch(/Cmd\+W.*Close Window/);
    fireEvent.keyUp(field, { key: 'Meta' });
    fireEvent.keyDown(field, { key: 'Meta', metaKey: true });
    fireEvent.keyDown(field, { key: 'q', code: 'KeyQ', metaKey: true });
    expect(screen.getByRole('alert').textContent).toMatch(/Cmd\+Q.*Quit/);
    fireEvent.keyDown(field, { key: 'w', code: 'KeyW', metaKey: true });
    fireEvent.keyUp(field, { key: 'Meta' });
    expect(field.value).toBe('Cmd+Q+W');
    expect(screen.getByRole('alert').textContent).toContain('Cmd+Q+W uses two');
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field.value).toBe('Ctrl+Shift+F7');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(register).not.toHaveBeenCalled();
    expect(screen.queryByText('Discard')).toBeNull();
  } finally { dispose(); }
});

it('does not accept a valid prefix, a changed modifier or an interrupted press', () => {
  render(<SystemShortcuts />);
  const field = screen.getByLabelText('Toggle Audience shortcut') as HTMLInputElement;
  act(() => field.focus());
  fireEvent.keyDown(field, { key: 'F7', metaKey: true });
  fireEvent.keyUp(field, { key: 'F7', metaKey: true });
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: 'a', metaKey: true });
  fireEvent.keyUp(field, { key: 'Meta' });
  expect(screen.getByRole('alert').textContent).toContain('Cmd+F7+A');
  fireEvent.keyDown(field, { key: 'F7', ctrlKey: true });
  fireEvent.keyDown(field, { key: 'Shift', ctrlKey: true, shiftKey: true });
  fireEvent.keyUp(field, { key: 'F7' });
  expect(screen.getByRole('alert').textContent).toContain('before pressing');
  fireEvent.keyDown(field, { key: 'F7', metaKey: true });
  act(() => field.blur());
  fireEvent.keyUp(field, { key: 'Meta' });
  expect(field.value).toBe('');
  expect(register).not.toHaveBeenCalled();
  expect(screen.queryByText('Discard')).toBeNull();
});

it('recovers Option punctuation, checks shifted aliases and waits for release before applying', async () => {
  setStreamBindings({ ...profile, sceneSwitchHotkeys: { scene: 'Alt+Super+>' } }, save);
  render(<SystemShortcuts />);
  const field = screen.getByLabelText('Toggle Audience shortcut') as HTMLInputElement;
  act(() => field.focus());
  fireEvent.keyDown(field, { key: '˘', code: 'Period', metaKey: true, altKey: true, shiftKey: true });
  fireEvent.keyUp(field, { key: 'Meta' });
  expect(screen.getByRole('alert').textContent).toContain('Cmd+Option+Shift+Period is assigned to Switch to Intro');
  fireEvent.keyDown(field, { key: '≥', code: 'Period', metaKey: true, altKey: true });
  expect(field.value).toBe('Cmd+Option+Period');
  expect(screen.queryByText('Discard')).toBeNull();
  fireEvent.keyUp(field, { key: 'Meta', altKey: true });
  fireEvent.keyUp(field, { key: 'Alt' });
  expect(screen.getByText('Discard')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Apply shortcuts' }));
  await screen.findByText('Applied');
  expect(register).toHaveBeenCalledExactlyOnceWith({ audience: 'Alt+Super+.' });
});

it('shows a system registration failure without the IPC wrapper and lets the operator retry', async () => {
  const error = 'The system couldn’t register Ctrl+Shift+F7. It may already be in use. Try another combination.';
  register.mockRejectedValueOnce(new Error(`Error invoking remote method 'cast:output-shortcuts:set': Error: ${error}`));
  render(<SystemShortcuts />);
  const field = screen.getByLabelText('Toggle Audience shortcut') as HTMLInputElement;
  act(() => field.focus());
  fireEvent.keyDown(field, { key: 'F7', ctrlKey: true, shiftKey: true });
  fireEvent.keyUp(field, { key: 'F7' });
  const apply = screen.getByRole('button', { name: 'Apply shortcuts' });
  fireEvent.click(apply);
  expect((await screen.findByRole('alert')).textContent).toBe(error);
  expect(localStorage.getItem(savedKey)).toBeNull();
  expect(field.value).toBe('Ctrl+Shift+F7');
  fireEvent.click(apply);
  await screen.findByText('Applied');
  expect(screen.queryByRole('alert')).toBeNull();
});
