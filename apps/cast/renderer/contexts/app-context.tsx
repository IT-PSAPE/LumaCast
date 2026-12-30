import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useObservabilityPort } from './observability-port';
import { NDI_OUTPUT_NAMES, ndiOutputRecord, type NdiDiagnostics, type NdiOutputConfig, type NdiOutputConfigMap, type NdiOutputName, type NdiOutputState } from '@lumacast/protocol';
import type { ThemeMode } from '../types/ui';
import { useAppStore, useShallow, type AppStoreState } from './app-store';
import { castApi, guarded } from '@renderer/runtime/cast-gateway';
import { loadingScreenLeaving } from '@renderer/runtime/loading-screen';
import {
  deriveNdiOutputStatus,
  ndiOutputStatusFromKey,
  ndiOutputStatusKey,
  type NdiOutputStatus,
} from '../utils/ndi-output-status';

// ─── Types ──────────────────────────────────────────────────────────

type CastSlice = Pick<AppStoreState,
  | 'snapshot' | 'isLoadingSnapshot' | 'snapshotLoadError' | 'canUndo' | 'canRedo' | 'undoLabel' | 'redoLabel'
  | 'mutate' | 'mutatePatch' | 'mutateWithResult' | 'applyPatchLocally'
  | 'undo' | 'redo' | 'runOperation' | 'setStatusText' | 'retrySnapshotLoad'>;

interface ThemeSlice {
  state: { themeMode: ThemeMode; resolvedTheme: 'light' | 'dark' };
  actions: { setThemeMode: (mode: ThemeMode) => void };
}

interface NdiSlice {
  state: { outputConfigs: NdiOutputConfigMap; outputState: NdiOutputState };
  actions: {
    setOutputEnabled: (name: NdiOutputName, enabled: boolean) => void;
    updateOutputConfig: (name: NdiOutputName, config: Partial<NdiOutputConfig>) => void;
  };
}

type StatusBarStateSlice = Pick<AppStoreState, 'isRunningOperation' | 'operationText' | 'statusText' | 'statusSeq'>;

// ─── Provider (bootstrap-only; state lives in zustand store) ────────

export function AppProvider({ children }: { children: ReactNode }) {
  const { record } = useObservabilityPort();
  const retrySnapshotLoad = useAppStore((s) => s.retrySnapshotLoad);
  const setSystemPref = useAppStore((s) => s.setSystemPref);
  const setNdiDiagnostics = useAppStore((s) => s.setNdiDiagnostics);
  const setNdiOutputConfigsState = useAppStore((s) => s.setNdiOutputConfigsState);
  const setNdiOutputStateValue = useAppStore((s) => s.setNdiOutputStateValue);
  const setMediaDerivativeStatusText = useAppStore((s) => s.setMediaDerivativeStatusText);
  const applyPatchLocally = useAppStore((s) => s.applyPatchLocally);
  const handlePersistenceProgress = useAppStore((s) => s.handlePersistenceProgress);
  const handleSessionState = useAppStore((s) => s.handleSessionState);
  const handleSessionProject = useAppStore((s) => s.handleSessionProject);
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);

  // Before the first load, so no change made while it runs is missed.
  useEffect(() => {
    let heard = false;
    const unsubscribeState = castApi.onSessionState?.((state) => {
      heard = true;
      handleSessionState(state);
    });
    const unsubscribeProject = castApi.onSessionProject?.(handleSessionProject);
    void castApi.sessionGetState?.().then((state) => {
      if (!heard) handleSessionState(state);
    }).catch((error) => {
      console.error('[AppProvider] Failed to get the session state:', error);
    });
    return () => {
      heard = true;
      unsubscribeState?.();
      unsubscribeProject?.();
    };
  }, [handleSessionProject, handleSessionState]);

  // Initial snapshot load.
  useEffect(() => {
    void retrySnapshotLoad();
  }, [retrySnapshotLoad]);

  // System theme preference subscription.
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    function handleChange(e: MediaQueryListEvent) {
      setSystemPref(e.matches ? 'dark' : 'light');
    }
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [setSystemPref]);

  // The title bar and native controls must follow the same resolved preference,
  // including when the app's explicit theme differs from the operating system.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    if (castApi.platform === 'win32' || castApi.platform === 'linux') {
      // The loading screen is dark in either theme, and so are the controls over it.
      void guarded('Update window theme', () => loadingScreenLeaving().then(() => castApi.setWindowTheme(resolvedTheme)));
    }
  }, [resolvedTheme]);

  // Every switch of an NDI output, whoever made it: the operator, an automation, the assistant or a failure guard.
  // What is on when the window opens was not switched now.
  const ndiStateLoadedRef = useRef(false);
  useEffect(() => useAppStore.subscribe((state, before) => {
    if (state.ndiOutputState !== before.ndiOutputState && ndiStateLoadedRef.current) {
      for (const name of NDI_OUTPUT_NAMES) {
        const enabled = state.ndiOutputState[name];
        if (enabled !== before.ndiOutputState[name]) record('ndi', `NDI output turned ${enabled ? 'on' : 'off'}`, { output: name });
      }
    }
    const failure = state.ndiSwitchFailure;
    if (failure && failure !== before.ndiSwitchFailure) {
      record('ndi', `NDI output could not be turned ${failure.enabled ? 'on' : 'off'}`, { output: failure.name, error: failure.error }, 'error');
    }
  }), [record]);

  // NDI diagnostics + output state subscriptions.
  const lastSenderNamesRef = useRef<Record<NdiOutputName, string | null>>(ndiOutputRecord(() => null));
  const lastErrorRef = useRef<string | null>(null);
  useEffect(() => {
    void castApi.getNdiDiagnostics().then(setNdiDiagnostics).catch((error) => {
      console.error('[AppProvider] Failed to get NDI diagnostics:', error);
    });
    void castApi.getNdiOutputConfigs().then(setNdiOutputConfigsState).catch((error) => {
      console.error('[AppProvider] Failed to get output config:', error);
    });
    void castApi.getNdiOutputState().then(setNdiOutputStateValue).catch((error) => {
      console.error('[AppProvider] Failed to get output state:', error);
    }).finally(() => { ndiStateLoadedRef.current = true; });

    const unsubscribeOutput = castApi.onNdiOutputStateChanged(setNdiOutputStateValue);
    const unsubscribeDiagnostics = castApi.onNdiDiagnosticsChanged((diagnostics) => {
      // Synthesize sender lifecycle events by diffing current diagnostics
      // against the previous snapshot — keeps the timeline in sync with
      // the main process without needing dedicated IPC events.
      const prev = lastSenderNamesRef.current;
      for (const name of NDI_OUTPUT_NAMES) {
        const sender = diagnostics.senders[name];
        const previousName = prev[name];
        const nextName = sender?.senderName ?? null;
        if (previousName === nextName) continue;
        if (!previousName && nextName) {
          record('ndi', 'NDI sender started', { output: name, senderName: nextName });
        } else if (previousName && !nextName) {
          record('ndi', 'NDI sender stopped', { output: name, senderName: previousName });
        } else if (previousName && nextName) {
          record('ndi', 'NDI sender renamed', { output: name, from: previousName, to: nextName });
        }
        prev[name] = nextName;
      }
      if (diagnostics.lastError && diagnostics.lastError !== lastErrorRef.current) {
        record('ndi', 'NDI reported an error', { error: diagnostics.lastError }, 'error');
      }
      lastErrorRef.current = diagnostics.lastError;
      setNdiDiagnostics(diagnostics);
    });
    const unsubscribeDerivativeProgress = castApi.onMediaDerivativeProgress((progress) => {
      if (progress.patch) {
        void applyPatchLocally(progress.patch).catch((error) => {
          console.error('[AppProvider] Failed to apply media derivative patch:', error);
        });
      }
      setMediaDerivativeStatusText(progress.statusText);
    });
    // Reuses the media-derivatives status slot rather than adding a new one:
    // both are the same kind of message to the user (an ambient background
    // media task is running), and the slot already has exactly the wanted
    // behavior — subordinate to an explicit operation or persistence
    // messaging, and reset to "Ready" once its own statusText goes null.
    const unsubscribeLibraryProgress = castApi.onMediaLibraryProgress((progress) => {
      if (progress.patch) {
        // Applying the patch is what keeps the renderer's snapshot in step
        // with the rows main just repointed to their library copy — without
        // it, undo could resurrect a stale external path.
        void applyPatchLocally(progress.patch, 'library', progress.previousSrc).catch((error) => {
          console.error('[AppProvider] Failed to apply media library patch:', error);
        });
      }
      setMediaDerivativeStatusText(progress.statusText);
    });
    const unsubscribePersistenceProgress = castApi.onPersistenceProgress(handlePersistenceProgress);
    return () => {
      unsubscribeOutput();
      unsubscribeDiagnostics();
      unsubscribeDerivativeProgress();
      unsubscribeLibraryProgress();
      unsubscribePersistenceProgress();
    };
  }, [applyPatchLocally, handlePersistenceProgress, record, setMediaDerivativeStatusText, setNdiDiagnostics, setNdiOutputConfigsState, setNdiOutputStateValue]);

  return <>{children}</>;
}

// ─── Hooks ──────────────────────────────────────────────────────────

/** Its writes belong to the project of the render they came from, however long the caller holds on to them. */
export function useCast(): CastSlice {
  const project = useAppStore((s) => s.project);
  const slice = useAppStore(
    useShallow((s) => ({
      snapshot: s.snapshot,
      isLoadingSnapshot: s.isLoadingSnapshot,
      snapshotLoadError: s.snapshotLoadError,
      canUndo: s.canUndo,
      canRedo: s.canRedo,
      undoLabel: s.undoLabel,
      redoLabel: s.redoLabel,
      mutate: s.mutate,
      mutatePatch: s.mutatePatch,
      mutateWithResult: s.mutateWithResult,
      applyPatchLocally: s.applyPatchLocally,
      undo: s.undo,
      redo: s.redo,
      runOperation: s.runOperation,
      setStatusText: s.setStatusText,
      retrySnapshotLoad: s.retrySnapshotLoad,
    })),
  );
  const { mutate, mutatePatch, mutateWithResult } = slice;
  const writes = useMemo<Pick<CastSlice, 'mutate' | 'mutatePatch' | 'mutateWithResult'>>(() => ({
    mutate: (action) => mutate(action, project),
    mutatePatch: (action, history) => mutatePatch(action, { ...history, project }),
    mutateWithResult: (action, batchId) => mutateWithResult(action, batchId, project),
  }), [mutate, mutatePatch, mutateWithResult, project]);
  return useMemo(() => ({ ...slice, ...writes }), [slice, writes]);
}

export function useTheme(): ThemeSlice {
  const themeMode = useAppStore((s) => s.themeMode);
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
  const setThemeMode = useAppStore((s) => s.setThemeMode);
  return useMemo(
    () => ({
      state: { themeMode, resolvedTheme },
      actions: { setThemeMode },
    }),
    [themeMode, resolvedTheme, setThemeMode],
  );
}

export function useNdi(): NdiSlice {
  const outputConfigs = useAppStore((s) => s.ndiOutputConfigs);
  const outputState = useAppStore((s) => s.ndiOutputState);
  const setStoreOutputEnabled = useAppStore((s) => s.setNdiOutputEnabled);
  const setOutputEnabled = useCallback((name: NdiOutputName, enabled: boolean) => {
    // The store has logged the failure and AppProvider records it.
    void setStoreOutputEnabled(name, enabled).catch(() => undefined);
  }, [setStoreOutputEnabled]);
  const updateOutputConfig = useAppStore((s) => s.updateNdiOutputConfig);
  return useMemo(
    () => ({
      state: { outputConfigs, outputState },
      actions: {
        setOutputEnabled,
        updateOutputConfig,
      },
    }),
    [outputConfigs, outputState, setOutputEnabled, updateOutputConfig],
  );
}

export { useAppStore } from './app-store';

export function useStatusBarState(): StatusBarStateSlice {
  return useAppStore(
    useShallow((s) => ({
      isRunningOperation: s.isRunningOperation,
      operationText: s.operationText,
      statusText: s.statusText,
      statusSeq: s.statusSeq,
    })),
  );
}

export function useNdiDiagnostics(): NdiDiagnostics | null {
  return useAppStore((s) => s.ndiDiagnostics);
}

/**
 * The single reading of each NDI output (off / ready / live / unavailable),
 * shared by the toolbar toggles, the status bar and the menu. Selects by string
 * key so per-frame diagnostics updates do not re-render subscribers.
 */
export function useNdiOutputStatus(): Record<NdiOutputName, NdiOutputStatus> {
  const keys = useAppStore(useShallow((s) => (
    ndiOutputRecord((name) => ndiOutputStatusKey(deriveNdiOutputStatus(name, s.ndiOutputState, s.ndiDiagnostics)))
  )));
  return useMemo(() => ndiOutputRecord((name) => ndiOutputStatusFromKey(keys[name])), [keys]);
}
