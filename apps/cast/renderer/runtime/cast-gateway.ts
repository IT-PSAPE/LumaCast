/**
 * The renderer's single gateway to the main process (`window.castApi`).
 *
 * Every renderer module reaches main through `castApi` from here; ESLint forbids
 * a direct `window.castApi` anywhere else under `apps/cast/renderer`. The
 * gateway owns three cross-cutting policies so feature code does not re-implement
 * them per call site:
 *
 *  - lazy, typed access (`castApi` re-reads `window.castApi` on every property
 *    access, so it works when the bridge is absent in browser preview and when
 *    tests replace `window.castApi`);
 *  - one error sink (`reportCastError` / `guarded`) that logs and surfaces a
 *    toast once a reporter is registered (see `CastGatewayToasts`);
 *  - an optimistic-update helper (`optimistic`) that applies local state first
 *    and rolls it back if the main-process call fails.
 */
import type { AppSnapshot, MainApi } from '@lumacast/protocol';
import type { StreamShortcutProfile } from '@lumacast/stream-model';
import { wasErrorShown } from './readable-error';

/** Renderer-side view of the cast-local crash-recovery bridge exposed by the preload. */
export interface LiveRecoveryState {
  itemRef: { type: 'presentation' | 'lyric'; id: string };
  playlistEntryId: string | null;
  slideId: string;
}

export interface RecoveryInfo {
  recovered: boolean;
  liveState: LiveRecoveryState | null;
}

export interface CastRecoveryApi {
  reportLiveState: (state: LiveRecoveryState | null) => void;
  takeRecoveryInfo: () => Promise<RecoveryInfo>;
  /** Reloads the window through main recovery so the last live slide is restored. */
  reloadRenderer: () => void;
}

export interface CastProjectApi {
  /** `getSnapshot` as JSON text. Read it with `readProject`. */
  getSnapshotText: () => Promise<string>;
}

/** The stream runtime lives in main and costs nothing until a renderer asks for it. */
export interface CastStreamRuntimeApi {
  /** Starts the stream runtime (idempotent, asks for nothing). Must resolve before the first `window.streamApi` call. */
  startStreamRuntime: () => Promise<void>;
  prepareStreamShortcuts: (next?: StreamShortcutProfile) => Promise<StreamShortcutProfile>;
}

/** A connected display an output can fill. */
export interface OutputDisplay {
  id: string;
  name: string;
  width: number;
  height: number;
  /** LumaCast's own window is on this display. */
  hostsWorkbench: boolean;
}

export interface CastOutputDisplaysApi {
  listOutputDisplays: () => Promise<OutputDisplay[]>;
  onOutputDisplaysChanged: (callback: (displays: OutputDisplay[]) => void) => () => void;
}

export interface CastOutputShortcutsApi {
  setOutputShortcuts: (bindings: Record<string, string>) => Promise<void>;
  onOutputShortcut: (listener: (id: string) => void) => () => void;
  setShortcutCapture: (active: boolean) => Promise<void>;
}

export type CastApi = MainApi & Partial<CastProjectApi> & Partial<CastRecoveryApi> & Partial<CastStreamRuntimeApi> & Partial<CastOutputDisplaysApi> & Partial<CastOutputShortcutsApi>;

/** The live bridge, or `undefined` outside Electron (browser preview, tests). */
export function getCastApi(): CastApi | undefined {
  const host = (typeof window !== 'undefined' ? window : globalThis) as { castApi?: CastApi };
  return host.castApi;
}

export function hasCastApi(): boolean {
  return getCastApi() !== undefined;
}

export const castApi: CastApi = new Proxy({} as CastApi, {
  get(_target, property) {
    const api = getCastApi();
    return api ? Reflect.get(api, property) : undefined;
  },
  has(_target, property) {
    const api = getCastApi();
    return api ? Reflect.has(api, property) : false;
  },
});

/** Reads the whole open project. As text where the bridge offers it, because it copies objects slowly. */
export async function readProject(): Promise<AppSnapshot> {
  if (!castApi.getSnapshotText) return castApi.getSnapshot();
  return JSON.parse(await castApi.getSnapshotText()) as AppSnapshot;
}

export interface CastErrorReport {
  /** Short operator-facing description of what failed, e.g. "Delete theme". */
  label: string;
  message: string;
  error: unknown;
}

export type CastErrorReporter = (report: CastErrorReport) => void;

let reporter: CastErrorReporter | null = null;

/** Registers the UI sink for gateway errors; returns an unregister function. */
export function setCastErrorReporter(next: CastErrorReporter | null): () => void {
  reporter = next;
  return () => {
    if (reporter === next) reporter = null;
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Unknown error';
}

/** Logs the failure and hands it to the registered reporter (the toast layer). */
export function reportCastError(label: string, error: unknown): void {
  console.error(`[castApi] ${label} failed`, error);
  if (wasErrorShown(error)) return;
  reporter?.({ label, message: errorMessage(error), error });
}

/**
 * Awaits a main-process call and reports a rejection instead of leaving it
 * unhandled. Resolves with the value, or `undefined` after reporting.
 */
export async function guarded<T>(label: string, call: Promise<T> | (() => Promise<T>)): Promise<T | undefined> {
  try {
    return await (typeof call === 'function' ? call() : call);
  } catch (error) {
    reportCastError(label, error);
    return undefined;
  }
}

/**
 * Optimistic update: `apply` runs immediately and returns the `rollback` that
 * restores prior state; `commit` is the main-process call. A rejected commit
 * rolls back, reports once, and resolves `undefined`.
 */
export async function optimistic<T>(options: {
  label: string;
  apply: () => () => void;
  commit: () => Promise<T>;
}): Promise<T | undefined> {
  const rollback = options.apply();
  try {
    return await options.commit();
  } catch (error) {
    rollback();
    reportCastError(options.label, error);
    return undefined;
  }
}
