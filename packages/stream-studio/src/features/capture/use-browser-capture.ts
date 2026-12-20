import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { StreamAPI, StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import type { RuntimeSource } from '../../source/source-runtime';
import { browserAudioCaptureConstraints } from './helpers';
import { BrowserFramePresenter, type BrowserFrame } from './browser-frame-presenter';
import type { SourceStatus } from './use-capture';
import type { BrowserSessionConfig } from './use-browser-sessions';

export interface UseBrowserCaptureParams {
  api: StreamAPI;
  allSources: RuntimeSource[];
  allSourcesRef: RefObject<RuntimeSource[]>;
  activeSourceIds: ReadonlySet<string>;
  activeSourceIdsRef: RefObject<Set<string>>;
  imageElements: RefObject<Map<string, HTMLImageElement>>;
  runtimes: RefObject<Map<string, MediaStream>>;
  runtimeRevision: number;
  browserSessionRevision: number;
  getReadyBrowserSession: (id: string) => BrowserSessionConfig | null;
  getBrowserFrameToken: (id: string) => string | null;
  captureSessionGeneration: RefObject<number>;
  attachRuntime: (source: StreamSource, stream: MediaStream) => Promise<void>;
  stopRuntimeRaw: (runtimeId: string, clearStatus?: boolean) => void;
  setSourceStatus: (runtimeId: string, status: SourceStatus) => void;
}

/**
 * Browser-source media: paints frames pushed from main onto the mounted
 * `<img>` (buffering the latest frame until the element mounts) and attaches
 * or detaches each source's audio capture as its audio setting toggles.
 */
export function useBrowserCapture(params: UseBrowserCaptureParams) {
  const {
    api, allSources, allSourcesRef, activeSourceIds, activeSourceIdsRef, imageElements, runtimes, runtimeRevision,
    browserSessionRevision, getReadyBrowserSession, getBrowserFrameToken, captureSessionGeneration, attachRuntime, stopRuntimeRaw, setSourceStatus,
  } = params;
  const browserAudioInFlight = useRef(new Set<BrowserSessionConfig>());
  const browserAudioFailures = useRef(new Map<string, BrowserSessionConfig>());
  const browserAudioSessions = useRef(new WeakMap<MediaStream, BrowserSessionConfig>());
  const pendingBrowserFrames = useRef(new Map<string, BrowserFrame>());
  const browserPresenters = useRef(new Map<string, BrowserFramePresenter>());
  const apiRef = useRef(api);
  apiRef.current = api;
  const acknowledge = useCallback((sourceId: string, sequence: number) => {
    try { apiRef.current.ackBrowserSourceFrame(sourceId, sequence); } catch { /* The host may be closing. */ }
  }, []);

  const onBrowserElement = useCallback((sourceId: string, image: HTMLImageElement) => {
    const presenter = new BrowserFramePresenter(
      image,
      (next) => { if (browserPresenters.current.get(sourceId) === presenter) imageElements.current.set(sourceId, next); },
      (ready) => setSourceStatus(sourceId, ready ? { state: 'ready' } : {
        state: 'unavailable', message: 'The browser source could not provide a frame.',
      }),
      (sequence) => acknowledge(sourceId, sequence),
      (token) => getBrowserFrameToken(sourceId) === token,
    );
    browserPresenters.current.set(sourceId, presenter);
    const frame = pendingBrowserFrames.current.get(sourceId);
    if (frame) {
      pendingBrowserFrames.current.delete(sourceId);
      presenter.accept(frame);
    }
    return () => {
      if (browserPresenters.current.get(sourceId) === presenter) browserPresenters.current.delete(sourceId);
      if (imageElements.current.get(sourceId) === presenter.image) imageElements.current.delete(sourceId);
      presenter.dispose();
    };
  }, [acknowledge, getBrowserFrameToken, imageElements, setSourceStatus]);

  useEffect(() => api.onBrowserSourceFrame((sourceId, frame, sequence, sessionToken) => {
    const currentToken = getBrowserFrameToken(sourceId);
    if (!currentToken || currentToken !== sessionToken) { acknowledge(sourceId, sequence); return; }
    const presenter = browserPresenters.current.get(sourceId);
    if (presenter) presenter.accept({ frame, sequence, sessionToken });
    else if (activeSourceIdsRef.current.has(sourceId)) {
      const previous = pendingBrowserFrames.current.get(sourceId);
      if (previous) acknowledge(sourceId, previous.sequence);
      pendingBrowserFrames.current.set(sourceId, { frame, sequence, sessionToken });
    } else acknowledge(sourceId, sequence);
  }), [api, activeSourceIdsRef, acknowledge, getBrowserFrameToken]);

  useEffect(() => {
    for (const [id, frame] of pendingBrowserFrames.current) {
      if (activeSourceIds.has(id)) continue;
      pendingBrowserFrames.current.delete(id);
      acknowledge(id, frame.sequence);
    }
  }, [activeSourceIds, acknowledge]);

  const activeBrowserSources = allSources.filter((source) => activeSourceIds.has(source.id) && source.kind === 'browser');
  const browserAudioSignature = JSON.stringify(activeBrowserSources
    .map((source) => ({ id: source.id, enabled: source.browserAudioEnabled === true, url: source.url ?? '' })));

  useEffect(() => {
    const enabledBrowserSources = JSON.parse(browserAudioSignature) as Array<{ id: string; enabled: boolean }>;
    const enabledIds = new Set(enabledBrowserSources.filter((source) => source.enabled).map((source) => source.id));
    for (const [id, session] of browserAudioFailures.current) {
      if (!enabledIds.has(id) || getReadyBrowserSession(id) !== session) browserAudioFailures.current.delete(id);
    }
    for (const [sourceId, stream] of runtimes.current) {
      const source = allSourcesRef.current.find((item) => item.id === sourceId);
      const capturedSession = browserAudioSessions.current.get(stream);
      if (source?.kind === 'browser' && (!enabledIds.has(sourceId)
        || (capturedSession && capturedSession !== getReadyBrowserSession(sourceId)))) stopRuntimeRaw(sourceId, false);
    }
    for (const { id, enabled } of enabledBrowserSources) {
      const generation = captureSessionGeneration.current;
      const session = getReadyBrowserSession(id);
      if (!enabled || !session || runtimes.current.has(id) || browserAudioInFlight.current.has(session)
        || browserAudioFailures.current.get(id) === session) continue;
      const isCurrent = () => generation === captureSessionGeneration.current
        && activeSourceIdsRef.current.has(id) && getReadyBrowserSession(id) === session
        && allSourcesRef.current.some((item) => item.id === id && item.kind === 'browser' && item.browserAudioEnabled);
      browserAudioInFlight.current.add(session);
      void (async () => {
        let stream: MediaStream | null = null;
        try {
          let captureId: string | null = null;
          // A navigation during the host's readiness wait invalidates the
          // grant. Retry that case once against the new page only.
          for (let attempt = 0; attempt < 2 && captureId === null; attempt += 1) {
            captureId = await api.getBrowserSourceAudioCaptureId(id);
            if (!isCurrent()) return;
          }
          if (captureId === null) throw new Error('The browser source changed while audio was being captured. Enable audio again to retry.');
          stream = await navigator.mediaDevices.getUserMedia(browserAudioCaptureConstraints(captureId));
          if (!isCurrent()) {
            stream.getTracks().forEach((track) => track.stop());
            stream = null;
            return;
          }
          if (stream.getAudioTracks().length === 0) throw new Error('The browser source did not provide an audio track.');
          const source = allSourcesRef.current.find((item) => item.id === id && item.kind === 'browser' && item.browserAudioEnabled);
          if (!source) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          browserAudioSessions.current.set(stream, session);
          await attachRuntime(source, stream);
          if (!isCurrent() && runtimes.current.get(id) === stream) stopRuntimeRaw(id, false);
          stream = null;
        } catch (error) {
          if (stream && runtimes.current.get(id) === stream) stopRuntimeRaw(id, false);
          else stream?.getTracks().forEach((track) => track.stop());
          if (isCurrent()) {
            browserAudioFailures.current.set(id, session);
            setSourceStatus(id, { state: 'unavailable', message: friendlyError(error) });
          }
        } finally {
          browserAudioInFlight.current.delete(session);
        }
      })();
    }
  }, [activeSourceIdsRef, allSourcesRef, api, attachRuntime, browserAudioSignature, browserSessionRevision, captureSessionGeneration, getReadyBrowserSession, runtimeRevision, runtimes, setSourceStatus, stopRuntimeRaw]);

  /** Drops buffered frames and in-flight audio attempts (workspace change / unmount). */
  const resetBrowserCapture = useCallback(() => {
    browserAudioInFlight.current.clear();
    browserAudioFailures.current.clear();
    for (const presenter of browserPresenters.current.values()) presenter.reset();
    for (const [id, frame] of pendingBrowserFrames.current) acknowledge(id, frame.sequence);
    pendingBrowserFrames.current.clear();
  }, [acknowledge]);

  return { onBrowserElement, resetBrowserCapture };
}
