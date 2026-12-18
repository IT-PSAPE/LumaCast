import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import type { NdiActiveSenderDiagnostics, NdiDiagnostics } from '@lumacast/protocol';
import { createDefaultNdiOutputConfigs, ndiOutputRecord } from '@lumacast/protocol';
import { createEmptySenderAudioDiagnostics, createEmptySenderPerformanceDiagnostics } from '../../../../../packages/engine/src/ndi-diagnostics';
import { AppProvider, useAppStore, useCast, useNdi } from '../../../../../apps/cast/renderer/contexts/app-context';

const { recordObsEvent, matchMediaMock, defaultMediaQuery } = vi.hoisted(() => {
  const mediaQuery = {
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const matcher = vi.fn(() => mediaQuery);
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    writable: true,
    value: matcher,
  });
  return {
    recordObsEvent: vi.fn(),
    matchMediaMock: matcher,
    defaultMediaQuery: mediaQuery,
  };
});

vi.mock('../../../../../apps/cast/renderer/contexts/observability-port', () => ({
  useObservabilityPort: () => ({ record: recordObsEvent }),
}));

const baselineState = useAppStore.getState();

function createSender(senderName: string, connectionCount: number | null, framesSent: number): NdiActiveSenderDiagnostics {
  return {
    senderName,
    width: 1920,
    height: 1080,
    withAlpha: false,
    asyncVideoSend: false,
    connectionCount,
    tally: null,
    startedAtMs: 1,
    performance: { ...createEmptySenderPerformanceDiagnostics(), framesSent },
    audio: { ...createEmptySenderAudioDiagnostics(), lastSampleRate: 48000, lastChannels: 2 },
  };
}

function createDiagnostics({
  audienceSenderName = null,
  stageSenderName = null,
  audienceConnectionCount = audienceSenderName ? 1 : 0,
  stageConnectionCount = stageSenderName ? 1 : 0,
  audienceFramesSent = audienceSenderName ? 1 : 0,
  stageFramesSent = stageSenderName ? 1 : 0,
  lastError = null,
}: {
  audienceSenderName?: string | null;
  stageSenderName?: string | null;
  audienceConnectionCount?: number | null;
  stageConnectionCount?: number | null;
  audienceFramesSent?: number;
  stageFramesSent?: number;
  lastError?: string | null;
} = {}): NdiDiagnostics {
  return {
    outputState: ndiOutputRecord(() => false),
    outputConfig: { senderName: 'Audience', withAlpha: false },
    outputConfigs: createDefaultNdiOutputConfigs(),
    runtimeLoaded: true,
    runtimePath: '/ndi/runtime',
    activeSender: null,
    senders: {
      ...ndiOutputRecord(() => null),
      audience: audienceSenderName ? createSender(audienceSenderName, audienceConnectionCount, audienceFramesSent) : null,
      stage: stageSenderName ? createSender(stageSenderName, stageConnectionCount, stageFramesSent) : null,
    },
    availabilityDrops: ndiOutputRecord(() => ({ outputDisabled: 0, senderUnavailable: 0 })),
    sourceStatus: 'idle',
    lastError,
  };
}

describe('app-context selectors', () => {
  beforeEach(() => {
    cleanup();
    recordObsEvent.mockReset();
    matchMediaMock.mockImplementation(() => defaultMediaQuery);
    useAppStore.setState(baselineState, true);
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState(baselineState, true);
  });

  it('keeps useCast cold when only status text changes', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useCast();
    });

    act(() => {
      useAppStore.setState({ statusText: 'Saving…' });
    });

    expect(renders).toBe(1);

    act(() => {
      useAppStore.setState({ canUndo: true });
    });

    expect(renders).toBe(2);
    expect(result.current.canUndo).toBe(true);
  });

  it('keeps useNdi cold when only diagnostics change', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useNdi();
    });

    act(() => {
      useAppStore.setState({ ndiDiagnostics: createDiagnostics({ audienceSenderName: 'Audience' }) });
    });

    expect(renders).toBe(1);

    act(() => {
      useAppStore.setState({ ndiOutputState: { ...ndiOutputRecord(() => false), audience: true } });
    });

    expect(renders).toBe(2);
    expect(result.current.state.outputState.audience).toBe(true);
  });

  it('records NDI output requests and failures through the composed observability port', async () => {
    const setNdiOutputEnabled = vi.fn()
      .mockResolvedValueOnce({ audience: true, stage: false })
      .mockRejectedValueOnce(new Error('offline'));
    Object.defineProperty(window, 'castApi', { configurable: true, value: { setNdiOutputEnabled } });
    const { result } = renderHook(() => useNdi());

    act(() => result.current.actions.setOutputEnabled('audience', true));
    await waitFor(() => expect(setNdiOutputEnabled).toHaveBeenCalledWith('audience', true));
    await waitFor(() => expect(useAppStore.getState().ndiOutputState.audience).toBe(true));

    act(() => result.current.actions.setOutputEnabled('stage', true));
    await waitFor(() => expect(recordObsEvent).toHaveBeenCalledWith('error', 'Failed to toggle NDI output', {
      name: 'stage', enabled: true, error: 'Error: offline',
    }, 'error'));
    expect(recordObsEvent).toHaveBeenCalledWith('ndi', 'NDI output enabled', { name: 'audience' });
    expect(recordObsEvent).toHaveBeenCalledWith('ndi', 'NDI output enabled', { name: 'stage' });
  });
});

describe('AppProvider observability synthesis', () => {
  beforeEach(() => {
    recordObsEvent.mockReset();
  });

  it('records every sender-name and lastError transition while diagnostics stream', async () => {
    const onNdiDiagnosticsChanged = vi.fn();
    const onNdiOutputStateChanged = vi.fn();
    const onMediaDerivativeProgress = vi.fn();
    const onPersistenceProgress = vi.fn();
    const diagnostics = createDiagnostics();

    Object.defineProperty(window, 'castApi', {
      writable: true,
      value: {
        getSnapshot: vi.fn(() => Promise.resolve(null)),
        getNdiDiagnostics: vi.fn(() => Promise.resolve(diagnostics)),
        getNdiOutputConfigs: vi.fn(() => Promise.resolve(createDefaultNdiOutputConfigs())),
        getNdiOutputState: vi.fn(() => Promise.resolve({ audience: false, stage: false })),
        onNdiOutputStateChanged: vi.fn((listener: (state: { audience: boolean; stage: boolean }) => void) => {
          onNdiOutputStateChanged.mockImplementation(listener);
          return () => {};
        }),
        onNdiDiagnosticsChanged: vi.fn((listener: (next: NdiDiagnostics) => void) => {
          onNdiDiagnosticsChanged.mockImplementation(listener);
          return () => {};
        }),
        onMediaDerivativeProgress: vi.fn((listener: (progress: { statusText: string | null }) => void) => {
          onMediaDerivativeProgress.mockImplementation(listener);
          return () => {};
        }),
        onMediaLibraryProgress: vi.fn(() => () => {}),
        onPersistenceProgress: vi.fn((listener: (progress: import('@lumacast/protocol').PersistenceProgress) => void) => {
          onPersistenceProgress.mockImplementation(listener);
          return () => {};
        }),
      },
    });

    render(<AppProvider><div /></AppProvider>);

    await waitFor(() => {
      expect(window.castApi.onNdiDiagnosticsChanged).toHaveBeenCalled();
      expect(window.castApi.onNdiOutputStateChanged).toHaveBeenCalled();
      expect(window.castApi.onMediaDerivativeProgress).toHaveBeenCalled();
      expect(window.castApi.onPersistenceProgress).toHaveBeenCalled();
    });

    act(() => {
      onNdiDiagnosticsChanged(createDiagnostics({ audienceSenderName: 'Audience A' }));
      onNdiDiagnosticsChanged(createDiagnostics({ audienceSenderName: 'Audience B', lastError: 'boom' }));
      onNdiDiagnosticsChanged(createDiagnostics({ lastError: null }));
      onNdiDiagnosticsChanged(createDiagnostics({ stageSenderName: 'Stage A', lastError: 'boom 2' }));
    });

    expect(recordObsEvent.mock.calls).toEqual([
      ['ndi', 'Sender created', { output: 'audience', senderName: 'Audience A' }],
      ['ndi', 'Sender renamed', { output: 'audience', from: 'Audience A', to: 'Audience B' }],
      ['error', 'NDI error', { error: 'boom' }, 'error'],
      ['ndi', 'Sender destroyed', { output: 'audience', senderName: 'Audience B' }],
      ['ndi', 'Sender created', { output: 'stage', senderName: 'Stage A' }],
      ['error', 'NDI error', { error: 'boom 2' }, 'error'],
    ]);
  });

  it('clears only derivative-owned status text when media derivative progress goes idle', async () => {
    const onMediaDerivativeProgress = vi.fn();
    const onPersistenceProgress = vi.fn();

    Object.defineProperty(window, 'castApi', {
      writable: true,
      value: {
        getSnapshot: vi.fn(() => Promise.resolve(null)),
        getNdiDiagnostics: vi.fn(() => Promise.resolve(createDiagnostics())),
        getNdiOutputConfigs: vi.fn(() => Promise.resolve(createDefaultNdiOutputConfigs())),
        getNdiOutputState: vi.fn(() => Promise.resolve({ audience: false, stage: false })),
        onNdiOutputStateChanged: vi.fn(() => () => {}),
        onNdiDiagnosticsChanged: vi.fn(() => () => {}),
        onMediaDerivativeProgress: vi.fn((listener: (progress: { statusText: string | null }) => void) => {
          onMediaDerivativeProgress.mockImplementation(listener);
          return () => {};
        }),
        onMediaLibraryProgress: vi.fn(() => () => {}),
        onPersistenceProgress: vi.fn((listener: (progress: import('@lumacast/protocol').PersistenceProgress) => void) => {
          onPersistenceProgress.mockImplementation(listener);
          return () => {};
        }),
      },
    });

    render(<AppProvider><div /></AppProvider>);

    await waitFor(() => {
      expect(window.castApi.onMediaDerivativeProgress).toHaveBeenCalled();
      expect(window.castApi.onPersistenceProgress).toHaveBeenCalled();
    });

    act(() => {
      onMediaDerivativeProgress({ statusText: 'Generating media thumbnails 0/3' });
    });
    expect(useAppStore.getState().statusText).toBe('Generating media thumbnails 0/3');

    act(() => {
      onMediaDerivativeProgress({ statusText: null });
    });
    expect(useAppStore.getState().statusText).toBe('Ready');

    act(() => {
      useAppStore.getState().setStatusText('Saving…');
      onMediaDerivativeProgress({ statusText: null });
    });
    expect(useAppStore.getState().statusText).toBe('Saving…');
  });

  it('applies media-derivative progress patches immediately so metadata is not dropped while thumbnails continue', async () => {
    const onMediaDerivativeProgress = vi.fn();

    Object.defineProperty(window, 'castApi', {
      writable: true,
      value: {
        getSnapshot: vi.fn(() => Promise.resolve({
          presentations: [],
          lyrics: [],
          slides: [],
          slideElements: [],
          mediaAssets: [{
            id: 'asset-1',
            name: 'Asset',
            type: 'image',
            src: 'cast-media://asset-1',
            width: null,
            height: null,
            duration: null,
            codec: null,
            order: 0,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          }],
          overlays: [],
          presentationThemes: [],
          lyricThemes: [],
          overlayThemes: [],
          stages: [],
          playlists: [],
          playlistEntries: [],
          cues: [],
          automations: [],
          triggerBindings: [],
        })),
        getNdiDiagnostics: vi.fn(() => Promise.resolve(createDiagnostics())),
        getNdiOutputConfigs: vi.fn(() => Promise.resolve(createDefaultNdiOutputConfigs())),
        getNdiOutputState: vi.fn(() => Promise.resolve({ audience: false, stage: false })),
        onNdiOutputStateChanged: vi.fn(() => () => {}),
        onNdiDiagnosticsChanged: vi.fn(() => () => {}),
        onMediaDerivativeProgress: vi.fn((listener: (progress: { statusText: string | null; patch?: import('@lumacast/protocol').SnapshotPatch }) => void) => {
          onMediaDerivativeProgress.mockImplementation(listener);
          return () => {};
        }),
        onMediaLibraryProgress: vi.fn(() => () => {}),
        onPersistenceProgress: vi.fn(() => () => {}),
      },
    });

    render(<AppProvider><div /></AppProvider>);

    await waitFor(() => {
      expect(useAppStore.getState().snapshot?.mediaAssets[0]?.id).toBe('asset-1');
      expect(window.castApi.onMediaDerivativeProgress).toHaveBeenCalled();
    });

    act(() => {
      onMediaDerivativeProgress({
        statusText: 'Generating media thumbnails 0/1',
        patch: {
          version: 1,
          deletes: {},
          upserts: {
            mediaAssets: [{
              id: 'asset-1',
              name: 'Asset',
              type: 'image',
              src: 'cast-media://asset-1',
              width: 1920,
              height: 1080,
              duration: null,
              codec: null,
              order: 0,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            }],
          },
        },
      });
    });

    await waitFor(() => {
      expect(useAppStore.getState().snapshot?.mediaAssets[0]?.width).toBe(1920);
      expect(useAppStore.getState().snapshot?.mediaAssets[0]?.height).toBe(1080);
      expect(useAppStore.getState().statusText).toBe('Generating media thumbnails 0/1');
    });
  });
});
