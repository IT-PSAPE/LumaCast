import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useObservabilityPort } from './observability-port';
import type { AppSnapshot, NdiDiagnostics, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName, NdiOutputState } from '@lumacast/protocol';
import type { SnapshotPatch } from '@lumacast/protocol';
import type { ThemeMode } from '../types/ui';
import { useAppStore, useShallow } from './app-store';
import { castApi } from '@renderer/runtime/cast-gateway';
import {
  deriveNdiOutputStatus,
  isSenderLive,
  ndiOutputStatusFromKey,
  ndiOutputStatusKey,
  type NdiOutputStatus,
} from '../utils/ndi-output-status';

// ─── Types ──────────────────────────────────────────────────────────

interface CastSlice {
  snapshot: AppSnapshot | null;
  isLoadingSnapshot: boolean;
  snapshotLoadError: string | null;
  canUndo: boolean;
  canRedo: boolean;
  mutate: (action: () => Promise<AppSnapshot>) => Promise<AppSnapshot>;
  mutatePatch: (action: () => Promise<SnapshotPatch>) => Promise<AppSnapshot>;
  applyPatchLocally: (patch: SnapshotPatch) => Promise<AppSnapshot | null>;
  beginHistoryBatch: () => void;
  endHistoryBatch: () => void;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  runOperation: <T>(text: string, action: () => Promise<T>) => Promise<T>;
  setStatusText: (text: string) => void;
  retrySnapshotLoad: () => Promise<void>;
}

interface ThemeSlice {
  state: { themeMode: ThemeMode; resolvedTheme: 'light' | 'dark' };
  actions: { setThemeMode: (mode: ThemeMode) => void };
}

interface NdiSlice {
  state: { outputConfigs: NdiOutputConfigMap; outputState: NdiOutputState };
  actions: {
    setOutputEnabled: (name: NdiOutputName, enabled: boolean) => void;
    toggleAudienceOutput: () => void;
    toggleStageOutput: () => void;
    updateOutputConfig: (name: NdiOutputName, config: Partial<NdiOutputConfig>) => void;
  };
}

interface StatusBarStateSlice {
  isRunningOperation: boolean;
  operationText: string | null;
  statusText: string;
  statusSeq: number;
}

interface NdiLiveStateSlice {
  audienceLive: boolean;
  stageLive: boolean;
}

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
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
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

  // Apply theme attribute to document root.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
  }, [resolvedTheme]);

  // NDI diagnostics + output state subscriptions.
  const lastSenderNamesRef = useRef<{ audience: string | null; stage: string | null }>({ audience: null, stage: null });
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
    });

    const unsubscribeOutput = castApi.onNdiOutputStateChanged(setNdiOutputStateValue);
    const unsubscribeDiagnostics = castApi.onNdiDiagnosticsChanged((diagnostics) => {
      // Synthesize sender lifecycle events by diffing current diagnostics
      // against the previous snapshot — keeps the timeline in sync with
      // the main process without needing dedicated IPC events.
      const prev = lastSenderNamesRef.current;
      for (const name of ['audience', 'stage'] as const) {
        const sender = diagnostics.senders[name];
        const previousName = prev[name];
        const nextName = sender?.senderName ?? null;
        if (previousName === nextName) continue;
        if (!previousName && nextName) {
          record('ndi', 'Sender created', { output: name, senderName: nextName });
        } else if (previousName && !nextName) {
          record('ndi', 'Sender destroyed', { output: name, senderName: previousName });
        } else if (previousName && nextName) {
          record('ndi', 'Sender renamed', { output: name, from: previousName, to: nextName });
        }
        prev[name] = nextName;
      }
      if (diagnostics.lastError && diagnostics.lastError !== lastErrorRef.current) {
        record('error', 'NDI error', { error: diagnostics.lastError }, 'error');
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
        void applyPatchLocally(progress.patch).catch((error) => {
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

export function useCast(): CastSlice {
  return useAppStore(
    useShallow((s) => ({
      snapshot: s.snapshot,
      isLoadingSnapshot: s.isLoadingSnapshot,
      snapshotLoadError: s.snapshotLoadError,
      canUndo: s.canUndo,
      canRedo: s.canRedo,
      mutate: s.mutate,
      mutatePatch: s.mutatePatch,
      applyPatchLocally: s.applyPatchLocally,
      beginHistoryBatch: s.beginHistoryBatch,
      endHistoryBatch: s.endHistoryBatch,
      undo: s.undo,
      redo: s.redo,
      runOperation: s.runOperation,
      setStatusText: s.setStatusText,
      retrySnapshotLoad: s.retrySnapshotLoad,
    })),
  );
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
  const { record } = useObservabilityPort();
  const setOutputEnabled = useCallback((name: NdiOutputName, enabled: boolean) => {
    record('ndi', `NDI output ${enabled ? 'enabled' : 'disabled'}`, { name });
    void setStoreOutputEnabled(name, enabled).catch((error) => {
      record('error', 'Failed to toggle NDI output', { name, enabled, error: String(error) }, 'error');
    });
  }, [record, setStoreOutputEnabled]);
  const toggleAudienceOutput = useCallback(() => setOutputEnabled('audience', !outputState.audience), [outputState.audience, setOutputEnabled]);
  const toggleStageOutput = useCallback(() => setOutputEnabled('stage', !outputState.stage), [outputState.stage, setOutputEnabled]);
  const updateOutputConfig = useAppStore((s) => s.updateNdiOutputConfig);
  return useMemo(
    () => ({
      state: { outputConfigs, outputState },
      actions: {
        setOutputEnabled,
        toggleAudienceOutput,
        toggleStageOutput,
        updateOutputConfig,
      },
    }),
    [outputConfigs, outputState, setOutputEnabled, toggleAudienceOutput, toggleStageOutput, updateOutputConfig],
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

export function useNdiLiveState(): NdiLiveStateSlice {
  return useAppStore(
    useShallow((s) => ({
      audienceLive: isSenderLive(s.ndiDiagnostics?.senders.audience ?? null),
      stageLive: isSenderLive(s.ndiDiagnostics?.senders.stage ?? null),
    })),
  );
}

/**
 * The single reading of each NDI output (off / ready / live / unavailable),
 * shared by the toolbar toggles, the status bar and the menu. Selects by string
 * key so per-frame diagnostics updates do not re-render subscribers.
 */
export function useNdiOutputStatus(): Record<NdiOutputName, NdiOutputStatus> {
  const audienceKey = useAppStore((s) => ndiOutputStatusKey(deriveNdiOutputStatus('audience', s.ndiOutputState, s.ndiDiagnostics)));
  const stageKey = useAppStore((s) => ndiOutputStatusKey(deriveNdiOutputStatus('stage', s.ndiOutputState, s.ndiDiagnostics)));
  return useMemo(
    () => ({ audience: ndiOutputStatusFromKey(audienceKey), stage: ndiOutputStatusFromKey(stageKey) }),
    [audienceKey, stageKey],
  );
}
