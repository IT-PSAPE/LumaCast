import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { StreamAPI, StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import type { RuntimeSource } from '../../source/source-runtime';
import { applyBrowserFrame, browserAudioCaptureConstraints } from './helpers';
import type { SourceStatus } from './use-capture';

export interface UseBrowserCaptureParams {
  api: StreamAPI;
  allSources: RuntimeSource[];
  allSourcesRef: RefObject<RuntimeSource[]>;
  activeSourceIds: ReadonlySet<string>;
  activeSourceIdsRef: RefObject<Set<string>>;
  imageElements: RefObject<Map<string, HTMLImageElement>>;
  runtimes: RefObject<Map<string, MediaStream>>;
  runtimeRevision: number;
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
    captureSessionGeneration, attachRuntime, stopRuntimeRaw, setSourceStatus,
  } = params;
  const browserAudioInFlight = useRef(new Set<string>());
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
    for (const sourceId of runtimes.current.keys()) {
      const source = allSourcesRef.current.find((item) => item.id === sourceId);
      if (source?.kind === 'browser' && !enabledIds.has(sourceId)) stopRuntimeRaw(sourceId, false);
    }
    for (const { id, enabled } of enabledBrowserSources) {
      const generation = captureSessionGeneration.current;
      const operationKey = `${id}:${generation}`;
      if (!enabled || runtimes.current.has(id) || browserAudioInFlight.current.has(operationKey)) continue;
      browserAudioInFlight.current.add(operationKey);
      void (async () => {
        let stream: MediaStream | null = null;
        try {
          const captureId = await api.getBrowserSourceAudioCaptureId(id);
          if (generation !== captureSessionGeneration.current || !activeSourceIdsRef.current.has(id)) return;
          stream = await navigator.mediaDevices.getUserMedia(browserAudioCaptureConstraints(captureId));
          if (generation !== captureSessionGeneration.current || !activeSourceIdsRef.current.has(id)) {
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
          await attachRuntime(source, stream);
          stream = null;
        } catch (error) {
          stream?.getTracks().forEach((track) => track.stop());
          if (generation === captureSessionGeneration.current && activeSourceIdsRef.current.has(id)
            && allSourcesRef.current.some((item) => item.id === id && item.kind === 'browser' && item.browserAudioEnabled)) {
            setSourceStatus(id, { state: 'unavailable', message: friendlyError(error) });
          }
        } finally {
          browserAudioInFlight.current.delete(operationKey);
        }
      })();
    }
  }, [activeSourceIdsRef, allSourcesRef, api, attachRuntime, browserAudioSignature, captureSessionGeneration, runtimeRevision, runtimes, setSourceStatus, stopRuntimeRaw]);

  /** Drops buffered frames and in-flight audio attempts (workspace change / unmount). */
  const resetBrowserCapture = useCallback(() => {
    browserAudioInFlight.current.clear();
    pendingBrowserFrames.current.clear();
  }, []);

  return { onBrowserElement, resetBrowserCapture };
}
