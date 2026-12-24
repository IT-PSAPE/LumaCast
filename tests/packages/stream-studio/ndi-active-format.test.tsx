// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useNdi } from '../../../packages/stream-studio/src/application/use-ndi';
import { publishCanvasFrame } from '../../../packages/stream-studio/src/canvas/canvas-frames';
import { NdiDialog } from '../../../packages/stream-studio/src/dialogs/ndi-dialog';
import { NdiChannelCard } from '../../../packages/stream-studio/src/features/channels/local-channel-cards';
import { ndiOutputFormat } from '../../../packages/stream-studio/src/output/ndi-media';

const sent = vi.hoisted(() => ({ pictures: 0 }));
vi.mock('../../../packages/stream-studio/src/output/ndi-video-sender', () => ({
  createNdiVideoSender: async () => ({ send: () => { sent.pictures += 1; return true; }, close: vi.fn() }),
}));
vi.mock('../../../packages/stream-studio/src/output/ndi-media-port', () => ({
  waitForNdiMediaPort: async () => new MessageChannel().port1, discardNdiMediaPort: vi.fn(),
}));

beforeEach(() => { sent.pictures = 0; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function installSender() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), fillRect: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as never);
  vi.stubGlobal('AudioContext', class {
    audioWorklet = { addModule: async () => undefined };
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async resume() {}
    async close() {}
    destination = {};
  });
  vi.stubGlobal('AudioWorkletNode', class {
    port = { onmessage: null, close() {} };
    connect() {}
    disconnect() {}
  });
  const api = { startSend: vi.fn().mockResolvedValue('sender'),
    sendAudio: vi.fn().mockResolvedValue(undefined), stopSend: vi.fn().mockResolvedValue(undefined) };
  const capture = { ensureMixer: () => ({ destinationFor: () => ({ stream: {} }) }) };
  return { api, capture };
}

it('keeps the running format until NDI is restarted after a Program take', async () => {
  const { api, capture } = installSender();
  const canvas = { current: document.createElement('canvas') };
  const sources: never[] = [];
  const activeIds = new Set<string>();
  const project = createDefaultProject('darwin');
  project.output.frameRate = 29.97;
  const next: StreamProject = { ...project, output: { ...project.output, width: 1280, height: 720, frameRate: 59.94 } };
  const { result, rerender } = renderHook(({ project: current }: { project: StreamProject }) => useNdi({
    api: api as never, capture: capture as never, programCanvas: canvas, project: current,
    sources, activeIds, onError: vi.fn(),
  }), { initialProps: { project } });
  await act(async () => { await result.current.startSending('Program', 1); });
  expect(api.startSend).toHaveBeenLastCalledWith({ senderName: 'Program', ...ndiOutputFormat(project.output) });
  expect(result.current.activeFormat).toEqual(ndiOutputFormat(project.output));
  rerender({ project: next });
  expect(result.current.activeFormat).toEqual(ndiOutputFormat(project.output));
  await act(async () => { await result.current.stopSending(); });
  expect(result.current.activeFormat).toBeNull();
  await act(async () => { await result.current.startSending('Program', 1); });
  expect(api.startSend).toHaveBeenLastCalledWith({ senderName: 'Program', width: 1280, height: 720, frameRateN: 60000, frameRateD: 1001 });
  expect(result.current.activeFormat).toEqual(ndiOutputFormat(next.output));
  await act(async () => { await result.current.stopSending(); });
});

it('sends each picture as Program finishes it, at the sender rate, and follows a remounted Program', async () => {
  const { api, capture } = installSender();
  const program = () => document.createElement('canvas');
  const programCanvas = { current: program() };
  const project = createDefaultProject('darwin');
  project.output.frameRate = 30;
  const { result } = renderHook(() => useNdi({
    api: api as never, capture: capture as never, programCanvas, project, sources: [], activeIds: new Set<string>(), onError: vi.fn(),
  }));
  vi.useFakeTimers();
  await act(async () => { await result.current.startSending('Program', 1); });
  expect(sent.pictures).toBe(1);
  // Program runs at 60 for a display. The sender takes every second picture.
  for (let i = 0; i < 6; i++) publishCanvasFrame(programCanvas.current, undefined, 60, 0);
  expect(sent.pictures).toBe(4);
  // A stalled Program still reaches receivers, slowly.
  act(() => { vi.advanceTimersByTime(300); });
  expect(sent.pictures).toBe(7);
  const replaced = programCanvas.current;
  programCanvas.current = program();
  act(() => { vi.advanceTimersByTime(100); });
  sent.pictures = 0;
  publishCanvasFrame(replaced, undefined, 30, 0);
  expect(sent.pictures).toBe(0);
  publishCanvasFrame(programCanvas.current, undefined, 30, 2);
  expect(sent.pictures).toBe(1);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(result.current.missedFrames).toBe(2);
  await act(async () => { await result.current.stopSending(); });
  sent.pictures = 0;
  publishCanvasFrame(programCanvas.current, undefined, 30, 0);
  act(() => { vi.advanceTimersByTime(300); });
  expect(sent.pictures).toBe(0);
});

it('shows the active format and restart guidance in the channel and dialog', () => {
  const project = createDefaultProject('darwin');
  const activeFormat = ndiOutputFormat({ width: 1920, height: 1080, frameRate: 29.97 });
  const output = { ...project.output, width: 1280, height: 720, frameRate: 60 };
  const props = { name: 'Program', onNameChange: vi.fn(), sending: true, starting: false, stopping: false,
    activeFormat, output, onStart: vi.fn(), onStop: vi.fn() };
  const card = render(<NdiChannelCard {...props} />);
  expect(card.getByText('1920 × 1080 · 29.97 FPS · Track 1')).toBeTruthy();
  expect(card.getByText('Restart NDI to apply the Program format.')).toBeTruthy();
  card.rerender(<NdiChannelCard {...props} output={{ ...output, width: 1920, height: 1080, frameRate: 29.97 }} />);
  expect(card.queryByText('Restart NDI to apply the Program format.')).toBeNull();
  card.unmount();
  const dialog = render(<NdiDialog api={{} as never} onClose={vi.fn()}
    sending starting={false} onStart={vi.fn()} onStop={vi.fn()} output={output} activeFormat={activeFormat} />);
  expect(dialog.getByText('1920 × 1080 · 29.97 FPS · Stereo')).toBeTruthy();
  expect(dialog.getByText('Restart NDI to apply the Program format.')).toBeTruthy();
});
