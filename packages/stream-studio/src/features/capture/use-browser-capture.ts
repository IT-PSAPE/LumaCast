import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { StreamAPI, StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import type { RuntimeSource } from '../../source/source-runtime';
import { applyBrowserFrame, browserAudioCaptureConstraints } from './helpers';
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
    browserSessionRevision, getReadyBrowserSession, captureSessionGeneration, attachRuntime, stopRuntimeRaw, setSourceStatus,
  } = params;
  const browserAudioInFlight = useRef(new Set<BrowserSessionConfig>());
  const browserAudioFailures = useRef(new Map<string, BrowserSessionConfig>());
  const browserAudioSessions = useRef(new WeakMap<MediaStream, BrowserSessionConfig>());
  const pendingBrowserFrames = useRef(new Map<string, ArrayBuffer>());

  const onBrowserElement = useCallback((sourceId: string, image: HTMLImageElement) => {
    const frame = pendingBrowserFrames.current.get(sourceId);
    if (!frame) return;
    pendingBrowserFrames.current.delete(sourceId);
    applyBrowserFrame(image, frame);
  }, []);

  useEffect(() => api.onBrowserSourceFrame((sourceId, frame) => {
    const image = imageElements.current.get(sourceId);
    if (image) applyBrowserFrame(image, frame);
    else pendingBrowserFrames.current.set(sourceId, frame);
  }), [api, imageElements]);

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
    pendingBrowserFrames.current.clear();
  }, []);

  return { onBrowserElement, resetBrowserCapture };
}
