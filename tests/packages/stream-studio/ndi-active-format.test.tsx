// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useNdi } from '../../../packages/stream-studio/src/application/use-ndi';
import { hasCanvasFrameSubscribers, publishCanvasFrame } from '../../../packages/stream-studio/src/canvas/canvas-frames';
import { ndiOutputFormat } from '../../../packages/stream-studio/src/output/ndi-media';

const owner = Symbol('output');
const sent = vi.hoisted(() => ({ pictures: 0, receiving: true }));
vi.mock('../../../packages/stream-studio/src/output/ndi-video-sender', () => ({
  createNdiVideoSender: async () => ({ send: () => { sent.pictures += 1; return true; }, close: vi.fn(), get receiving() { return sent.receiving; } }),
}));
vi.mock('../../../packages/stream-studio/src/output/ndi-media-port', () => ({
  waitForNdiMediaPort: async () => new MessageChannel().port1, discardNdiMediaPort: vi.fn(),
}));

beforeEach(() => { sent.pictures = 0; sent.receiving = true; });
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
  await act(async () => { await result.current.startSending('Program', 1, owner); });
  expect(api.startSend).toHaveBeenLastCalledWith({ senderName: 'Program', ...ndiOutputFormat(project.output) });
  rerender({ project: next });
  expect(api.startSend).toHaveBeenCalledOnce();
  await act(async () => { await result.current.stopSending(owner); });
  await act(async () => { await result.current.startSending('Program', 1, owner); });
  expect(api.startSend).toHaveBeenLastCalledWith({ senderName: 'Program', width: 1280, height: 720, frameRateN: 60000, frameRateD: 1001 });
  await act(async () => { await result.current.stopSending(owner); });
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
  await act(async () => { await result.current.startSending('Program', 1, owner); });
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
  await act(async () => { await result.current.stopSending(owner); });
  sent.pictures = 0;
  publishCanvasFrame(programCanvas.current, undefined, 30, 0);
  act(() => { vi.advanceTimersByTime(300); });
  expect(sent.pictures).toBe(0);
});

it('leaves Program alone while no receiver is connected, and follows it as soon as one is', async () => {
  const { api, capture } = installSender();
  const programCanvas = { current: document.createElement('canvas') };
  const project = createDefaultProject('darwin');
  const { result } = renderHook(() => useNdi({
    api: api as never, capture: capture as never, programCanvas, project, sources: [], activeIds: new Set<string>(), onError: vi.fn(),
  }));
  vi.useFakeTimers();
  sent.receiving = false;
  await act(async () => { await result.current.startSending('Program', 1, owner); });
  expect(hasCanvasFrameSubscribers(programCanvas.current)).toBe(false);
  sent.pictures = 0;
  act(() => { vi.advanceTimersByTime(3000); });
  expect(sent.pictures).toBe(3);
  sent.receiving = true;
  act(() => { vi.advanceTimersByTime(100); });
  expect(hasCanvasFrameSubscribers(programCanvas.current)).toBe(true);
  sent.receiving = false;
  act(() => { vi.advanceTimersByTime(100); });
  expect(hasCanvasFrameSubscribers(programCanvas.current)).toBe(false);
  expect(result.current.missedFrames).toBe(0);
  await act(async () => { await result.current.stopSending(owner); });
});
