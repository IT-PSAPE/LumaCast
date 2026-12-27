// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';

const fixture = vi.hoisted(() => ({
  studio: { ready: true, loadingError: null as string | null, programCanvasRef: { current: null as HTMLCanvasElement | null } },
  workbench: { runtime: { project: { output: { frameRate: 30 } } }, features: {
    program: { programProject: { output: { frameRate: 60 } } },
    ndi: {
      sending: false, sendOwner: null as symbol | null, sendRevision: 0, sendErrors: new Map<symbol, string>(),
      getSendOwner: vi.fn<() => symbol | null>(),
      startSending: vi.fn<(name: string, quality: number, owner: symbol) => Promise<void>>(),
      stopSending: vi.fn(), clearSendError: vi.fn(),
    },
  } },
  ndi: { state: { outputConfigs: { audience: { senderName: 'Audience' }, stage: { senderName: 'Stage' } } } },
  open: vi.fn(),
  capture: vi.fn(),
}));

vi.mock('@lumacast/stream-studio', async () => {
  const { createElement } = await import('react');
  return {
    useStreamStudio: () => fixture.studio,
    subscribeToCanvasFrames: vi.fn(),
    useWorkbenchContext: () => fixture.workbench,
    PreviewOutputCanvas: ({ ref }: { ref: React.Ref<HTMLCanvasElement> }) => createElement('canvas', { ref, 'aria-label': 'Preview output' }),
  };
});
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useNdi: () => fixture.ndi, useNdiOutputStatus: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({ useAppStore: { getState: () => ({}) } }));
vi.mock('../../../apps/cast/renderer/contexts/output-channels/output-window', () => ({ openOutputWindow: fixture.open }));

import { StreamOutputs, useCastFeeds } from '../../../apps/cast/renderer/application/stream/stream-outputs';
import { useActiveStreamOutputs } from '../../../apps/cast/renderer/application/stream/stream-outputs-wanted';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import { renderHook } from '@testing-library/react';

function channel(id: string, input: OutputChannel['input'], destination: OutputChannel['destination']): OutputChannel {
  return { id, name: id, input, destination, hiddenLayers: [], autoStart: false };
}
const display = { kind: 'display', displayId: 'screen', displayName: 'Screen' } as const;
const screen = { id: 'screen', name: 'Screen', width: 1920, height: 1080, hostsWorkbench: false };
let originalCapture: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  fixture.studio.ready = true;
  fixture.studio.loadingError = null;
  fixture.studio.programCanvasRef.current = document.createElement('canvas');
  const ndi = fixture.workbench.features.ndi;
  ndi.sending = false;
  ndi.sendOwner = null;
  ndi.sendRevision = 0;
  ndi.sendErrors.clear();
  ndi.getSendOwner.mockImplementation(() => ndi.sendOwner);
  ndi.startSending.mockImplementation(async (_name, _quality, owner) => { ndi.sendOwner = owner; });
  ndi.stopSending.mockImplementation(() => { ndi.sendOwner = null; });
  fixture.open.mockReturnValue({ close: vi.fn() });
  originalCapture = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'captureStream');
  Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', { configurable: true, value: fixture.capture });
  fixture.capture.mockImplementation(() => ({ getTracks: () => [{ stop: vi.fn() }] }));
  useOutputChannelsStore.setState({ channels: [], activeIds: new Set(), displays: [screen], reports: {}, savedFeeds: [], streamFeeds: {} });
});
afterEach(() => {
  cleanup();
  if (originalCapture) Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', originalCapture);
  else Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream');
});

describe('Stream output routes', () => {
  it("selects only active Stream inputs, and offers Show's pictures beside the feeds older sources use", () => {
    const picture = {} as MediaStream;
    const channels = [
      channel('program', 'stream-program', display),
      channel('off', 'stream-preview', display),
    ];
    useOutputChannelsStore.setState({ channels, activeIds: new Set(['program']), savedFeeds: [{ id: 'lyrics', name: 'Lyrics', input: 'show-preview', hiddenLayers: [] }], streamFeeds: { 'show-program': { stream: picture, warning: 'No sound' } } });
    const { result } = renderHook(() => ({ active: useActiveStreamOutputs(), feeds: useCastFeeds() }));
    expect(result.current.active.map(({ id }) => id)).toEqual(['program']);
    expect(result.current.feeds).toEqual([
      { id: 'show-program', name: 'Show – Program', stream: picture, warning: 'No sound', audible: true, offered: true },
      { id: 'show-preview', name: 'Show – Preview', stream: null, warning: undefined, audible: false, offered: true },
      { id: 'show-stage', name: 'Show – Stage', stream: null, warning: undefined, audible: false, offered: true },
      { id: 'lyrics', name: 'Lyrics', stream: null, warning: undefined, audible: false, offered: false },
    ]);
  });

  it('mirrors Program and shares one full-resolution Preview across displays, releasing only closed outputs', () => {
    const closeProgram = vi.fn();
    const closePreview = vi.fn();
    const closeOther = vi.fn();
    fixture.open.mockReturnValueOnce({ close: closeProgram }).mockReturnValueOnce({ close: closePreview }).mockReturnValueOnce({ close: closeOther });
    const channels = [channel('program', 'stream-program', display), channel('preview', 'stream-preview', display), channel('other', 'stream-preview', display)];
    useOutputChannelsStore.setState({ channels, activeIds: new Set(['program', 'preview', 'other']) });
    const view = render(<StreamOutputs />);
    const preview = view.getByLabelText('Preview output');
    expect(fixture.capture).not.toHaveBeenCalled();
    expect(fixture.open.mock.calls.map(([args]) => args.channelId)).toEqual(['program', 'preview', 'other']);
    expect(fixture.open.mock.calls.map(([args]) => args.canvas)).toEqual([fixture.studio.programCanvasRef.current, preview, preview]);
    expect(useOutputChannelsStore.getState().reports).toEqual({ program: { kind: 'live' }, preview: { kind: 'live' }, other: { kind: 'live' } });
    act(() => useOutputChannelsStore.getState().setActive('preview', false));
    expect(closePreview).toHaveBeenCalledOnce();
    expect(view.getByLabelText('Preview output')).toBe(preview);
    expect(closeOther).not.toHaveBeenCalled();
    view.unmount();
    expect(closeProgram).toHaveBeenCalledOnce();
    expect(closePreview).toHaveBeenCalledOnce();
    expect(closeOther).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().reports).toEqual({});
  });

  it('reports startup failures and clears them when ready or disabled', () => {
    fixture.studio.ready = false;
    fixture.studio.loadingError = 'Runtime unavailable';
    useOutputChannelsStore.setState({ channels: [channel('out', 'stream-program', display)], activeIds: new Set(['out']) });
    const view = render(<StreamOutputs />);
    expect(useOutputChannelsStore.getState().reports.out).toEqual({ kind: 'unavailable', message: 'Runtime unavailable' });
    fixture.studio.loadingError = null;
    view.rerender(<StreamOutputs />);
    expect(useOutputChannelsStore.getState().reports.out).toBeUndefined();
    fixture.studio.ready = true;
    view.rerender(<StreamOutputs />);
    expect(useOutputChannelsStore.getState().reports.out).toEqual({ kind: 'live' });
    act(() => useOutputChannelsStore.getState().setActive('out', false));
    expect(useOutputChannelsStore.getState().reports.out).toBeUndefined();
  });

  it('serializes NDI ownership, reports a blocked route, and starts it after release', () => {
    const ndi = fixture.workbench.features.ndi;
    const channels = [
      channel('one', 'stream-program', { kind: 'ndi', sender: 'audience' }),
      channel('two', 'stream-program', { kind: 'ndi', sender: 'stage' }),
    ];
    useOutputChannelsStore.setState({ channels, activeIds: new Set(['one', 'two']) });
    const view = render(<StreamOutputs />);
    expect(ndi.startSending).toHaveBeenCalledTimes(1);
    expect(ndi.startSending).toHaveBeenCalledWith('Audience', 1, expect.any(Symbol));
    view.rerender(<StreamOutputs />);
    expect(useOutputChannelsStore.getState().reports.two).toEqual({ kind: 'unavailable', message: expect.stringContaining('in use') });
    ndi.sending = true;
    view.rerender(<StreamOutputs />);
    expect(useOutputChannelsStore.getState().reports.one).toEqual({ kind: 'live' });
    act(() => useOutputChannelsStore.getState().setActive('one', false));
    ndi.sendRevision++;
    view.rerender(<StreamOutputs />);
    expect(ndi.startSending).toHaveBeenLastCalledWith('Stage', 1, expect.any(Symbol));
    expect(ndi.stopSending).toHaveBeenCalledOnce();
    view.unmount();
    expect(ndi.stopSending).toHaveBeenCalledTimes(2);
    expect(ndi.clearSendError).toHaveBeenCalledTimes(2);
  });

  it('reports an NDI start failure without repeatedly trying while mounted', () => {
    const ndi = fixture.workbench.features.ndi;
    useOutputChannelsStore.setState({
      channels: [channel('out', 'stream-program', { kind: 'ndi', sender: 'audience' })], activeIds: new Set(['out']),
    });
    const view = render(<StreamOutputs />);
    const owner = ndi.sendOwner!;
    ndi.sendOwner = null;
    ndi.sendErrors.set(owner, 'Sender unavailable');
    ndi.sendRevision++;
    view.rerender(<StreamOutputs />);
    expect(useOutputChannelsStore.getState().reports.out).toEqual({ kind: 'unavailable', message: 'Sender unavailable' });
    expect(ndi.startSending).toHaveBeenCalledOnce();
  });
});
