// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { type ReactNode } from 'react';
import {
  createDefaultNdiOutputConfigs, ndiOutputRecord, SESSION_OFF, type AppSnapshot, type MediaDerivativeProgress,
  type MediaLibraryProgress, type NdiActiveSenderDiagnostics, type NdiDiagnostics, type NdiOutputState,
  type PersistenceProgress, type SessionProjectChange, type SessionState,
} from '@lumacast/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPaletteProvider, useCommandPalette } from '../../../apps/cast/renderer/contexts/command-palette-context';
import { createScreenContext } from '../../../apps/cast/renderer/contexts/create-screen-context';
import { ObservabilityPortProvider } from '../../../apps/cast/renderer/contexts/observability-port';

let app: typeof import('../../../apps/cast/renderer/contexts/app-context');
const outputOff = ndiOutputRecord(() => false);
const configs = createDefaultNdiOutputConfigs();
const asset = {
  id: 'photo', type: 'image' as const, src: 'external', name: 'Photo', width: null, height: null,
  duration: null, codec: null, order: 0, createdAt: '1', updatedAt: '1',
};
const snapshot: AppSnapshot = {
  presentations: [], lyrics: [], slides: [], slideElements: [], mediaAssets: [asset], overlays: [],
  presentationThemes: [], lyricThemes: [], overlayThemes: [], stages: [], playlists: [], playlistEntries: [],
  cues: [], automations: [], triggerBindings: [],
};

function diagnostics(senderName: string | null = null, lastError: string | null = null, framesSent = 0): NdiDiagnostics {
  const sender = senderName !== null ? {
    senderName, connectionCount: framesSent ? 1 : 0, performance: { framesSent },
  } as unknown as NdiActiveSenderDiagnostics : null;
  return {
    outputState: outputOff, outputConfig: configs.audience, outputConfigs: configs,
    runtimeLoaded: true, runtimePath: '/ndi', activeSender: sender,
    senders: { ...ndiOutputRecord(() => null), audience: sender },
    availabilityDrops: ndiOutputRecord(() => ({ outputDisabled: 0, senderUnavailable: 0 })),
    sourceStatus: framesSent ? 'live' : 'idle', lastError,
  };
}

function channel<T>() {
  let listener: ((value: T) => void) | null = null;
  const unsubscribe = vi.fn(() => { listener = null; });
  const subscribe = vi.fn((callback: (value: T) => void) => { listener = callback; return unsubscribe; });
  return {
    subscribe, unsubscribe,
    emit(value: T) {
      if (!listener) throw new Error('No listener');
      listener(value);
    },
  };
}

function bridge() {
  const output = channel<NdiOutputState>();
  const diagnostic = channel<NdiDiagnostics>();
  const derivative = channel<MediaDerivativeProgress>();
  const library = channel<MediaLibraryProgress>();
  const persistence = channel<PersistenceProgress>();
  const session = channel<SessionState>();
  const project = channel<SessionProjectChange>();
  return {
    output, diagnostic, derivative, library, persistence, session, project,
    onSessionState: session.subscribe,
    onSessionProject: project.subscribe,
    sessionGetState: vi.fn(async (): Promise<SessionState> => SESSION_OFF),
    getSnapshot: vi.fn(async () => snapshot),
    getNdiDiagnostics: vi.fn(async () => diagnostics()),
    getNdiOutputConfigs: vi.fn(async () => configs),
    getNdiOutputState: vi.fn(async () => outputOff),
    setNdiOutputEnabled: vi.fn(async () => ({ ...outputOff, audience: true })),
    updateNdiOutputConfig: vi.fn(async () => configs),
    onNdiOutputStateChanged: output.subscribe,
    onNdiDiagnosticsChanged: diagnostic.subscribe,
    onMediaDerivativeProgress: derivative.subscribe,
    onMediaLibraryProgress: library.subscribe,
    onPersistenceProgress: persistence.subscribe,
  };
}

let api: ReturnType<typeof bridge>;
let mediaQuery: EventTarget & { matches: boolean };
const record = vi.fn();

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <ObservabilityPortProvider port={{ record }}>
      <app.AppProvider>{children}</app.AppProvider>
    </ObservabilityPortProvider>
  );
}

beforeAll(async () => {
  mediaQuery = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', vi.fn(() => mediaQuery));
  app = await import('../../../apps/cast/renderer/contexts/app-context');
});

beforeEach(async () => {
  api = bridge();
  vi.stubGlobal('castApi', api);
  record.mockClear();
  mediaQuery.matches = true;
  window.localStorage.clear();
  const state = app.useAppStore.getState();
  state.setThemeMode('system');
  state.setSystemPref('dark');
  state.setStatusText('Ready');
  await state.retrySnapshotLoad();
  await state.mutateWithResult(async () => ({ result: null, change: { kind: 'recovery', snapshot } }), null);
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
afterAll(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

describe('Cast application provider', () => {
  it('shows the session\'s project as it changes, and this library again afterwards', async () => {
    const { result, unmount } = renderHook(() => app.useCast(), { wrapper: Wrapper });
    await act(async () => {});
    const name = () => result.current.snapshot?.mediaAssets[0]?.name;
    const shared = { ...snapshot, mediaAssets: [{ ...asset, name: 'Shared' }] };
    act(() => {
      api.session.emit({ phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Sunday', hostName: 'Desk', code: null, stage: 'copying' });
      api.project.emit({ epoch: 1, seq: 4, kind: 'reset', snapshot: shared });
    });
    expect(name()).toBe('Shared');
    act(() => api.project.emit({
      epoch: 1, seq: 5, kind: 'patch', patch: { version: 5, upserts: { mediaAssets: [{ ...asset, name: 'Renamed' }] }, deletes: {} },
    }));
    expect(name()).toBe('Renamed');
    await act(async () => api.session.emit(SESSION_OFF));
    expect(name()).toBe('Photo');
    unmount();
    expect(api.session.unsubscribe).toHaveBeenCalled();
    expect(api.project.unsubscribe).toHaveBeenCalled();
  });

  it('subscribes to output, diagnostics, media and persistence events and cleans them up', async () => {
    const { result, unmount } = renderHook(() => ({
      cast: app.useCast(), theme: app.useTheme(), ndi: app.useNdi(), diagnostics: app.useNdiDiagnostics(),
      status: app.useStatusBarState(), outputs: app.useNdiOutputStatus(),
    }), { wrapper: Wrapper });
    await act(async () => {});
    expect(result.current.cast.snapshot).toEqual(snapshot);
    expect(result.current.outputs.audience).toEqual({ kind: 'off' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    act(() => {
      mediaQuery.matches = false;
      mediaQuery.dispatchEvent(Object.assign(new Event('change'), { matches: mediaQuery.matches }));
      api.output.emit({ ...outputOff, audience: true });
      api.diagnostic.emit(diagnostics('Studio'));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    act(() => {
      mediaQuery.matches = true;
      mediaQuery.dispatchEvent(Object.assign(new Event('change'), { matches: mediaQuery.matches }));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    act(() => {
      mediaQuery.matches = false;
      mediaQuery.dispatchEvent(Object.assign(new Event('change'), { matches: mediaQuery.matches }));
    });
    expect(result.current.outputs.audience).toEqual({ kind: 'ready' });
    expect(record).toHaveBeenCalledWith('ndi', 'NDI sender started', { output: 'audience', senderName: 'Studio' });

    act(() => api.diagnostic.emit(diagnostics('Studio', 'Receiver error', 1)));
    expect(result.current.outputs.audience).toEqual({ kind: 'live' });
    expect(record).toHaveBeenCalledWith('ndi', 'NDI reported an error', { error: 'Receiver error' }, 'error');
    act(() => api.diagnostic.emit(diagnostics('Renamed', 'Receiver error')));
    expect(record).toHaveBeenCalledWith('ndi', 'NDI sender renamed', { output: 'audience', from: 'Studio', to: 'Renamed' });
    expect(record.mock.calls.filter(([, , , level]) => level === 'error')).toHaveLength(1);
    act(() => api.diagnostic.emit(diagnostics()));
    expect(record).toHaveBeenCalledWith('ndi', 'NDI sender stopped', { output: 'audience', senderName: 'Renamed' });

    await act(async () => {
      api.derivative.emit({
        active: 1, queued: 0, completed: 0, total: 1, failed: 0, statusText: 'Preparing preview',
        patch: { version: 1, upserts: { mediaAssets: [{ ...asset, thumbnailSrc: 'preview' }] }, deletes: {} },
      });
    });
    expect(result.current.cast.snapshot?.mediaAssets[0].thumbnailSrc).toBe('preview');
    expect(result.current.status.statusText).toBe('Preparing preview');
    await act(async () => {
      api.library.emit({
        copied: 1, total: 1, statusText: null, previousSrc: 'external',
        patch: { version: 2, upserts: { mediaAssets: [{ ...asset, src: 'managed', updatedAt: '2' }] }, deletes: {} },
      });
    });
    expect(result.current.cast.snapshot?.mediaAssets[0].src).toBe('managed');
    expect(result.current.status.statusText).toBe('Ready');
    act(() => {
      api.derivative.emit({ active: 0, queued: 0, completed: 1, total: 1, failed: 0, statusText: null });
      api.library.emit({ copied: 1, total: 1, statusText: null });
    });
    act(() => api.persistence.emit({ operation: 'restoreProjectBackup', phase: 'working' }));
    expect(result.current.status.statusText).toBe('Restoring project');
    act(() => api.persistence.emit({ operation: 'restoreProjectBackup', phase: 'complete' }));
    expect(result.current.status.statusText).toBe('Ready');

    unmount();
    for (const event of [api.output, api.diagnostic, api.derivative, api.library, api.persistence]) {
      expect(event.unsubscribe).toHaveBeenCalledTimes(1);
    }
    mediaQuery.matches = true;
    mediaQuery.dispatchEvent(Object.assign(new Event('change'), { matches: mediaQuery.matches }));
    expect(app.useAppStore.getState().resolvedTheme).toBe('light');
  });

  it('keeps output status stable across frame updates and ignores empty sender names', async () => {
    const { result } = renderHook(() => app.useNdiOutputStatus(), { wrapper: Wrapper });
    await act(async () => {});
    act(() => {
      api.diagnostic.emit(diagnostics(''));
      api.diagnostic.emit(diagnostics());
    });
    expect(record).not.toHaveBeenCalled();
    act(() => {
      api.output.emit({ ...outputOff, audience: true });
      api.diagnostic.emit(diagnostics('Studio', null, 1));
    });
    const live = result.current;
    expect(live.audience).toEqual({ kind: 'live' });
    act(() => api.diagnostic.emit(diagnostics('Studio', null, 25)));
    expect(result.current).toBe(live);
  });

  it('reports failed NDI toggles and handles initial bridge failures without losing subscriptions', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('offline');
    api.getNdiDiagnostics.mockRejectedValueOnce(error);
    api.getNdiOutputConfigs.mockRejectedValueOnce(error);
    api.getNdiOutputState.mockRejectedValueOnce(error);
    api.setNdiOutputEnabled.mockRejectedValueOnce(error);
    const { result } = renderHook(() => app.useNdi(), { wrapper: Wrapper });
    await act(async () => {});
    expect(log).toHaveBeenCalledWith('[AppProvider] Failed to get NDI diagnostics:', error);
    expect(log).toHaveBeenCalledWith('[AppProvider] Failed to get output config:', error);
    expect(log).toHaveBeenCalledWith('[AppProvider] Failed to get output state:', error);
    await act(async () => result.current.actions.setOutputEnabled('stage', true));
    expect(record).not.toHaveBeenCalledWith('ndi', 'NDI output turned on', expect.anything());
    expect(record).toHaveBeenCalledWith('ndi', 'NDI output could not be turned on', {
      output: 'stage', error: 'Error: offline',
    }, 'error');
    act(() => app.useAppStore.setState({ ndiOutputState: outputOff }));
    api.setNdiOutputEnabled.mockResolvedValueOnce({ ...outputOff, audience: true });
    await act(async () => app.useAppStore.getState().setNdiOutputEnabled('audience', true));
    expect(record).toHaveBeenCalledWith('ndi', 'NDI output turned on', { output: 'audience' });
    // It stays on although main did not say no.
    api.setNdiOutputEnabled.mockResolvedValueOnce({ ...outputOff, audience: true });
    await act(async () => app.useAppStore.getState().setNdiOutputEnabled('audience', false));
    expect(record).toHaveBeenLastCalledWith('ndi', 'NDI output could not be turned off', { output: 'audience', error: null }, 'error');
    api.setNdiOutputEnabled.mockResolvedValueOnce(outputOff);
    await act(async () => result.current.actions.setOutputEnabled('audience', false));
    expect(record).toHaveBeenCalledWith('ndi', 'NDI output turned off', { output: 'audience' });
  });

  it('logs rejected local media patches and keeps status updates flowing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('patch rejected');
    const original = app.useAppStore.getState().applyPatchLocally;
    app.useAppStore.setState({ applyPatchLocally: vi.fn(async () => { throw error; }) });
    try {
      renderHook(() => app.useStatusBarState(), { wrapper: Wrapper });
      await act(async () => {});
      await act(async () => {
        api.derivative.emit({
          active: 1, queued: 0, completed: 0, total: 1, failed: 0, statusText: 'Preparing',
          patch: { version: 1, upserts: {}, deletes: {} },
        });
        api.library.emit({
          copied: 0, total: 1, statusText: 'Copying',
          patch: { version: 2, upserts: {}, deletes: {} },
        });
      });
      expect(log).toHaveBeenCalledWith('[AppProvider] Failed to apply media derivative patch:', error);
      expect(log).toHaveBeenCalledWith('[AppProvider] Failed to apply media library patch:', error);
      expect(app.useAppStore.getState().statusText).toBe('Copying');
    } finally {
      app.useAppStore.setState({ applyPatchLocally: original });
    }
  });
});

describe('renderer contexts', () => {
  it('opens, closes, and toggles the command palette', () => {
    const { result } = renderHook(() => useCommandPalette(), { wrapper: CommandPaletteProvider });
    expect(result.current.isOpen).toBe(false);
    act(() => result.current.open());
    expect(result.current.isOpen).toBe(true);
    act(() => result.current.close());
    expect(result.current.isOpen).toBe(false);
    act(() => result.current.toggle());
    expect(result.current.isOpen).toBe(true);
    act(() => result.current.toggle());
    expect(result.current.isOpen).toBe(false);
  });

  it('provides the screen value and fails clearly outside its provider', () => {
    const [Provider, useScreen] = createScreenContext<{ selected: string }>('DeckScreen');
    const { result } = renderHook(() => useScreen(), {
      wrapper: ({ children }) => <Provider value={{ selected: 'deck' }}>{children}</Provider>,
    });
    expect(result.current).toEqual({ selected: 'deck' });
    expect(() => renderHook(() => useScreen())).toThrow('DeckScreen must be used within DeckScreenProvider');
    expect(() => renderHook(() => useCommandPalette())).toThrow('useCommandPalette must be used within CommandPaletteProvider');
  });
});
