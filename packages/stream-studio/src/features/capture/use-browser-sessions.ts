import { useCallback, useEffect, useRef, useState } from 'react';
import { isPageSource, type BrowserSourceActivity, type StreamAPI } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { setOnlineVideoPlayback } from '../../source/online-video-playback';
import type { RuntimeSource } from '../../source/source-runtime';

export interface BrowserSessionStatus {
  state: 'starting' | 'ready' | 'unavailable';
  message?: string;
}

export interface UseBrowserSessionsParams {
  api: StreamAPI;
  /** Resource references from the merged draft, Program, and outgoing graphs. */
  sources: readonly RuntimeSource[];
  /** Resources visible in any current view, including previews and multiview. */
  activeSourceIds: ReadonlySet<string>;
  /** Resources retained by Program or an outgoing transition snapshot. */
  playbackSourceIds: ReadonlySet<string>;
  defaultViewport: { width: number; height: number };
  frameRateForSource: (sourceId: string) => number;
  onError: (message: string) => void;
  onSourceStatus?: (id: string, status: BrowserSessionStatus) => void;
}

export interface BrowserSessionConfig {
  id: string;
  url: string;
  width: number;
  height: number;
  /** Play the page's video and show nothing else of it. */
  video?: boolean;
}

interface BrowserSessionDesired {
  api: StreamAPI;
  config: BrowserSessionConfig;
  activity: BrowserSourceActivity;
  generation: number;
}

type BrowserSessionRequest = Omit<BrowserSessionDesired, 'generation'>;

interface PendingBrowserCreate {
  desired: BrowserSessionDesired;
  token: string;
  cancelRequested: boolean;
  cancelPromise: Promise<void> | null;
  cancelError: unknown;
}

interface BrowserSessionEntry {
  id: string;
  desired: BrowserSessionDesired | null;
  pageApi: StreamAPI | null;
  pageConfig: BrowserSessionConfig | null;
  pageGeneration: number | null;
  pageToken: string | null;
  pendingCreate: PendingBrowserCreate | null;
  lastActivityKey: string | null;
  attemptedActivityKey: string | null;
  failedCreate: BrowserSessionDesired | null;
  processing: boolean;
  dirty: boolean;
}

function normalizeUrl(url: string): string {
  try { return new URL(url).toString(); }
  catch { return url.trim(); }
}

function sameConfig(left: BrowserSessionConfig | null, right: BrowserSessionConfig): boolean {
  return left?.url === right.url && left.width === right.width && left.height === right.height && left.video === right.video;
}

function sameRequest(left: BrowserSessionDesired | null, right: BrowserSessionDesired): boolean {
  return left?.api === right.api && left.generation === right.generation && sameConfig(left.config, right.config);
}

function activityKey(activity: BrowserSourceActivity): string {
  return `${activity.active ? 1 : 0}:${activity.programActive ? 1 : 0}:${activity.resetOnEntry ? 1 : 0}:${activity.frameRate}:${activity.loop ? 1 : 0}`;
}

class BrowserSessionLifecycle {
  private readonly entries = new Map<string, BrowserSessionEntry>();
  private disposed = false;
  private generation = 0;

  constructor(
    private readonly onError: (message: string) => void,
    private readonly onSourceStatus?: (id: string, status: BrowserSessionStatus) => void,
    private readonly onReady?: () => void,
    /** The page is gone because nothing uses it any more. */
    private readonly onClosed?: (id: string) => void,
  ) {}

  /** The object also identifies this particular loaded page across async capture operations. */
  getReadySession(id: string): BrowserSessionConfig | null {
    const entry = this.entries.get(id);
    const desired = entry?.desired;
    if (this.disposed || !entry?.pageConfig || !desired?.activity.active
      || entry.pageApi !== desired.api || entry.pageGeneration !== desired.generation
      || !sameConfig(entry.pageConfig, desired.config)) return null;
    return entry.pageConfig;
  }

  /** Frames can arrive while loadURL is still pending. Accept that create's
   * token immediately, but never a token from a cancelled or older page. */
  getFrameToken(id: string): string | null {
    const entry = this.entries.get(id);
    const desired = entry?.desired;
    if (this.disposed || !entry || !desired?.activity.active) return null;
    if (entry.pendingCreate && !entry.pendingCreate.cancelRequested && sameRequest(desired, entry.pendingCreate.desired)) {
      return entry.pendingCreate.token;
    }
    if (entry.pageApi === desired.api && entry.pageGeneration === desired.generation && sameConfig(entry.pageConfig, desired.config)) {
      return entry.pageToken;
    }
    return null;
  }

  /** Whether something the host says about a page is about the current one, on show or not. */
  isCurrentPage(id: string, token: string): boolean {
    const entry = this.entries.get(id);
    return !this.disposed && (entry?.pageToken === token || (entry?.pendingCreate?.token === token && !entry.pendingCreate.cancelRequested));
  }

  reconcile(desiredSources: readonly BrowserSessionRequest[]): void {
    if (this.disposed) return;
    const desired = new Map(desiredSources.map((source) => [source.config.id, { ...source, generation: this.generation }]));
    for (const [id, entry] of this.entries) {
      entry.desired = desired.get(id) ?? null;
      if (entry.pendingCreate && (!entry.desired || !sameRequest(entry.desired, entry.pendingCreate.desired))) {
        this.cancelPendingCreate(entry);
      }
      entry.dirty = true;
      this.schedule(entry);
      desired.delete(id);
    }
    for (const [id, source] of desired) {
      const entry: BrowserSessionEntry = {
        id,
        desired: source,
        pageApi: null,
        pageConfig: null,
        pageGeneration: null,
        pageToken: null,
        pendingCreate: null,
        lastActivityKey: null,
        attemptedActivityKey: null,
        failedCreate: null,
        processing: false,
        dirty: true,
      };
      this.entries.set(id, entry);
      this.schedule(entry);
    }
  }

  reset(): void {
    this.generation += 1;
    for (const entry of this.entries.values()) {
      entry.desired = null;
      this.cancelPendingCreate(entry);
      entry.dirty = true;
      this.schedule(entry);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetEntriesForDisposal();
  }

  private resetEntriesForDisposal(): void {
    for (const entry of this.entries.values()) {
      entry.desired = null;
      this.cancelPendingCreate(entry);
      entry.dirty = true;
      this.schedule(entry);
    }
  }

  private schedule(entry: BrowserSessionEntry): void {
    if (entry.processing) return;
    entry.processing = true;
    void this.drain(entry).catch((error: unknown) => {
      if (!this.disposed) this.reportError(error);
    }).finally(() => {
      entry.processing = false;
      if (entry.dirty) this.schedule(entry);
    });
  }

  private cancelPendingCreate(entry: BrowserSessionEntry): void {
    const pending = entry.pendingCreate;
    if (!pending || pending.cancelRequested) return;
    pending.cancelRequested = true;
    // Close immediately while createBrowserSource is still awaiting loadURL.
    // The drain remains serialized and will not start a same-ID replacement
    // until both this close and the old create invocation have settled.
    try {
      pending.cancelPromise = pending.desired.api.closeBrowserSource(entry.id).then(() => undefined, (error: unknown) => {
        pending.cancelError = error;
      });
    } catch (error) {
      pending.cancelError = error;
      pending.cancelPromise = Promise.resolve();
    }
  }

  private async drain(entry: BrowserSessionEntry): Promise<void> {
    while (true) {
      entry.dirty = false;
      const desired = this.disposed ? null : entry.desired;

      if (!desired) {
        if (entry.pageApi) {
          const pageApi = entry.pageApi;
          entry.pageApi = null;
          entry.pageConfig = null;
          entry.pageGeneration = null;
          entry.pageToken = null;
          entry.lastActivityKey = null;
          entry.attemptedActivityKey = null;
          this.onClosed?.(entry.id);
          try {
            await pageApi.closeBrowserSource(entry.id);
          } catch (error) {
            if (!this.disposed) this.reportError(error);
          }
          continue;
        }
        if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
        return;
      }

      if (entry.pageApi && (entry.pageApi !== desired.api
        || !sameConfig(entry.pageConfig, desired.config)
        || entry.pageGeneration !== desired.generation)) {
        const pageApi = entry.pageApi;
        entry.pageApi = null;
        entry.pageConfig = null;
        entry.pageGeneration = null;
        entry.pageToken = null;
        entry.lastActivityKey = null;
        entry.attemptedActivityKey = null;
        try {
          await pageApi.closeBrowserSource(entry.id);
        } catch (error) {
          if (!this.disposed) this.reportError(error);
        }
        continue;
      }

      if (!entry.pageApi) {
        // Keep graph ownership even before the resource is visible. The first
        // active view starts loading; later inactive views retain and throttle it.
        if (!desired.activity.active) return;
        if (sameRequest(entry.failedCreate, desired)) return;
        if (entry.failedCreate && !sameRequest(entry.failedCreate, desired)) entry.failedCreate = null;
        this.notifyStatus(entry.id, { state: 'starting' });
        const pending: PendingBrowserCreate = {
          desired,
          token: crypto.randomUUID(),
          cancelRequested: false,
          cancelPromise: null,
          cancelError: null,
        };
        entry.pendingCreate = pending;
        let createError: unknown;
        try {
          const { id, url, width, height, video } = desired.config;
          await desired.api.createBrowserSource(id, url, width, height, pending.token, ...(video ? [true] : []));
        } catch (error) {
          createError = error;
        }

        if (pending.cancelRequested) {
          await pending.cancelPromise;
          if (pending.cancelError !== null) {
            if (!this.disposed) this.reportError(pending.cancelError);
            try {
              await pending.desired.api.closeBrowserSource(entry.id);
            } catch (error) {
              if (!this.disposed) this.reportError(error);
              const current = entry.desired;
              if (current && !this.disposed) entry.failedCreate = current;
              if (entry.pendingCreate === pending) entry.pendingCreate = null;
              return;
            }
          }
          if (entry.pendingCreate === pending) entry.pendingCreate = null;
          continue;
        }
        if (entry.pendingCreate === pending) entry.pendingCreate = null;

        if (createError !== undefined) {
          if (sameRequest(entry.desired, desired) && !this.disposed) {
            entry.failedCreate = desired;
            this.notifyStatus(entry.id, { state: 'unavailable', message: friendlyError(createError) });
            this.reportError(createError);
            return;
          }
          continue;
        }
        if (sameRequest(entry.desired, desired) && !this.disposed) {
          entry.pageApi = desired.api;
          entry.pageConfig = desired.config;
          entry.pageGeneration = desired.generation;
          entry.pageToken = pending.token;
          entry.lastActivityKey = null;
          entry.attemptedActivityKey = null;
          entry.failedCreate = null;
          this.notifyStatus(entry.id, { state: 'ready' });
          this.onReady?.();
        } else {
          // A graph can release this resource while Electron is still loading it.
          // Record ownership so the next iteration closes the stale window.
          entry.pageApi = desired.api;
          entry.pageConfig = desired.config;
          entry.pageGeneration = desired.generation;
          entry.pageToken = pending.token;
        }
        continue;
      }

      const key = activityKey(desired.activity);
      if (entry.lastActivityKey === key || entry.attemptedActivityKey === key) return;
      entry.attemptedActivityKey = key;
      try {
        await desired.api.setBrowserSourceActivity(desired.config.id, desired.activity);
      } catch (error) {
        const current = entry.desired;
        if (current && sameRequest(current, desired) && activityKey(current.activity) === key && !this.disposed) {
          this.reportError(error);
          return;
        }
        continue;
      }
      const current = entry.desired;
      if (current && sameRequest(current, desired) && activityKey(current.activity) === key && !this.disposed) {
        entry.lastActivityKey = key;
      }
    }
  }

  private notifyStatus(id: string, status: BrowserSessionStatus): void {
    try { this.onSourceStatus?.(id, status); }
    catch { /* A status observer must not interrupt native resource cleanup. */ }
  }

  private reportError(error: unknown): void {
    try { this.onError(friendlyError(error)); }
    catch { /* An error observer must not interrupt native resource cleanup. */ }
  }
}

export function useBrowserSessions({
  api,
  sources,
  activeSourceIds,
  playbackSourceIds,
  defaultViewport,
  frameRateForSource,
  onError,
  onSourceStatus,
}: UseBrowserSessionsParams) {
  const [readyRevision, setReadyRevision] = useState(0);
  const callbacks = useRef({ onError, onSourceStatus });
  callbacks.current = { onError, onSourceStatus };
  const lifecycle = useRef<BrowserSessionLifecycle | null>(null);
  if (!lifecycle.current) {
    lifecycle.current = new BrowserSessionLifecycle(
      (message) => callbacks.current.onError(message),
      (id, status) => {
        if (status.state !== 'ready') setOnlineVideoPlayback(id, status.state === 'unavailable' ? status.state : null);
        callbacks.current.onSourceStatus?.(id, status);
      },
      () => setReadyRevision((revision) => revision + 1),
      (id) => setOnlineVideoPlayback(id, null),
    );
  }

  // StrictMode replays effect cleanup/setup. Defer disposal by one microtask so
  // the replay can reactivate the same coordinator without closing its pages.
  const lifetimeToken = useRef(0);
  useEffect(() => {
    // The microtask must see the latest token (a replayed setup bumps it), so it reads the ref object itself.
    const latestToken = lifetimeToken;
    const token = ++latestToken.current;
    return () => {
      queueMicrotask(() => {
        if (latestToken.current === token) lifecycle.current?.dispose();
      });
    };
  }, []);

  useEffect(() => api.onOnlineVideoState((id, state, token) => {
    if (lifecycle.current?.isCurrentPage(id, token)) setOnlineVideoPlayback(id, state);
  }), [api]);

  useEffect(() => {
    const desired: BrowserSessionRequest[] = [];
    for (const source of sources) {
      if (!isPageSource(source) || !source.url?.trim()) continue;
      const video = source.kind === 'online-video';
      const active = activeSourceIds.has(source.id);
      desired.push({
        api,
        config: {
          id: source.id,
          url: normalizeUrl(source.url),
          // A video takes its own shape. The canvas must not decide it, or changing the canvas would reopen a video on air.
          width: video ? 1920 : source.browserViewportWidth ?? defaultViewport.width,
          height: video ? 1080 : source.browserViewportHeight ?? defaultViewport.height,
          ...(video ? { video } : {}),
        },
        activity: {
          active,
          programActive: playbackSourceIds.has(source.id),
          resetOnEntry: source.restartPlaybackWhenActive === true,
          frameRate: active ? frameRateForSource(source.id) : 1,
          ...(video ? { loop: source.loop === true } : {}),
        },
      });
    }
    lifecycle.current?.reconcile(desired);
  }, [api, sources, activeSourceIds, playbackSourceIds, defaultViewport.width, defaultViewport.height, frameRateForSource]);

  const getReadySession = useCallback((id: string) => lifecycle.current?.getReadySession(id) ?? null, []);
  const getFrameToken = useCallback((id: string) => lifecycle.current?.getFrameToken(id) ?? null, []);
  return { reset: () => lifecycle.current?.reset(), getReadySession, getFrameToken, readyRevision };
}
