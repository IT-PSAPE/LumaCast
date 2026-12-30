// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamAPI } from '@lumacast/stream-model';
import { Toaster, useToast } from '@lumacast/ui';
import { useRecording } from '../../../packages/stream-studio/src/features/recording/use-recording';
import { announceSaved, savedRecordingActions } from '../../../packages/stream-studio/src/shared/saved-recording';

let recorders: FakeRecorder[];
class FakeRecorder extends EventTarget {
  static isTypeSupported() { return true; }
  state = 'inactive';
  constructor() { super(); recorders.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
}
class FakeStream {
  getVideoTracks() { return []; }
  getTracks() { return []; }
}
beforeEach(() => { recorders = []; vi.stubGlobal('MediaRecorder', FakeRecorder); vi.stubGlobal('MediaStream', FakeStream); });
afterEach(async () => {
  act(() => { useToast().dismissAll(); });
  await waitFor(() => expect(screen.queryAllByRole('button')).toHaveLength(0));
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.queryByRole('button', { name });
function fakeApi(more: Partial<StreamAPI> = {}) {
  return {
    platform: 'linux', loadRecordingPreferences: async () => ({ directory: '', filenameFormat: 'test' }), listRecoveryFiles: async () => [],
    openRecording: async () => ({ id: 'recording-1', name: 'Sunday.webm' }), closeRecording: vi.fn(async () => 'Sunday.webm'),
    canOpenInRecast: vi.fn(async () => true), openInRecast: vi.fn(async () => undefined), showRecording: vi.fn(async () => undefined), ...more,
  } as unknown as StreamAPI;
}
async function recordWith(api: StreamAPI) {
  const project = createDefaultProject('linux');
  project.output.recordingAudioTracks = [];
  render(<Toaster />);
  const canvas = { current: { captureStream: () => new FakeStream() } as unknown as HTMLCanvasElement };
  const { result } = renderHook(() => useRecording({ api, project, programCanvasRef: canvas,
    ensureMixer: () => ({ resume: async () => undefined }) as never, setActionError: vi.fn(), working: false, setWorking: vi.fn() }));
  await act(async () => { await result.current.startRecording(); });
  return result;
}

it('offers a saved recording to Recast, naming the recording and never a file', async () => {
  const api = fakeApi();
  const result = await recordWith(api);
  await act(async () => { result.current.stopRecording(); });
  expect(await screen.findByText('Recording saved')).toBeTruthy();
  expect(screen.getByText('Sunday.webm')).toBeTruthy();
  fireEvent.click(button('Show in Folder')!);
  expect(api.showRecording).toHaveBeenCalledExactlyOnceWith('recording-1');
  fireEvent.click(button('Open in Recast')!);
  expect(api.openInRecast).toHaveBeenCalledExactlyOnceWith('recording-1');
});

it('offers only the folder without Recast, or when looking for it fails', async () => {
  for (const canOpenInRecast of [async () => false, async () => { throw new Error('gone'); }]) {
    const actions = await savedRecordingActions(fakeApi({ canOpenInRecast }), 'recording-1');
    expect([actions.action.label, actions.secondaryAction]).toEqual(['Show in Folder', undefined]);
  }
});

it('says why a recording could not be opened', async () => {
  const api = fakeApi({ openInRecast: async () => { throw new Error("Error invoking remote method 'stream:open-in-recast': Error: The recording was moved or deleted."); } });
  render(<Toaster />);
  const actions = await savedRecordingActions(api, 'recording-1');
  act(() => announceSaved('replay', 'Replay.webm', actions));
  expect(screen.getByText('Replay saved')).toBeTruthy();
  fireEvent.click(button('Open in Recast')!);
  expect(await screen.findByText('The recording could not be opened in Recast')).toBeTruthy();
  expect(screen.getByText('The recording was moved or deleted.')).toBeTruthy();
});

it('offers what was saved of a recording that broke off', async () => {
  const api = fakeApi();
  const result = await recordWith(api);
  await act(async () => { recorders[0]!.dispatchEvent(new Event('error')); });
  await waitFor(() => expect(result.current.recordingError).toContain('Saved partial recording Sunday.webm'));
  expect(screen.queryByText('Recording saved')).toBeNull();
  fireEvent.click(button('Open in Recast')!);
  expect(api.openInRecast).toHaveBeenCalledExactlyOnceWith('recording-1');
});

it('says nothing when the app closes right after', async () => {
  const api = fakeApi();
  const result = await recordWith(api);
  await act(async () => { await result.current.drainForShutdown(); });
  expect(api.closeRecording).toHaveBeenCalledOnce();
  expect(screen.queryByText('Recording saved')).toBeNull();
});
