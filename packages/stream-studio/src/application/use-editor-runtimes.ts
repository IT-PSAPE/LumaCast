import { useMemo, useRef, type RefObject } from 'react';
import type { UseCaptureResult } from '../features/capture';
import { projectMeterLevels } from '../audio/meter-levels';
import { createRuntimeProjector, projectRuntimeRecord } from '../canvas/runtime-projection';
import type { StreamSource } from '@lumacast/stream-model';
import type { PreviewMediaPlaybackState } from '../source/media-playback';

/**
 * Projects the capture runtimes and DOM media elements down to the sources the
 * editor can see. The refs keep a stable identity and are re-pointed each
 * render, which is what the sources feature and the docks read.
 */
export function useEditorRuntimes(
  visibleEditorRuntimeSources: readonly StreamSource[],
  capture: Pick<UseCaptureResult, 'runtimes' | 'applicationAudioInputs' | 'applicationAudioSessions' | 'mediaPlaybackStates' | 'meterLevels'>,
  elements: {
    videoElements: RefObject<Map<string, HTMLVideoElement>>;
    mediaElements: RefObject<Map<string, HTMLMediaElement>>;
    previewMediaElements: Map<string, HTMLMediaElement>;
    previewMediaPlaybackStates: Readonly<Record<string, PreviewMediaPlaybackState>>;
    imageElements: RefObject<Map<string, HTMLImageElement>>;
  },
) {
  const project = useMemo(() => createRuntimeProjector(visibleEditorRuntimeSources), [visibleEditorRuntimeSources]);
  const runtimes = useRef(capture.runtimes.current);
  runtimes.current = project(capture.runtimes.current);
  const applicationAudioInputs = useRef(capture.applicationAudioInputs.current);
  applicationAudioInputs.current = project(capture.applicationAudioInputs.current);
  const applicationAudioSessions = useRef(capture.applicationAudioSessions.current);
  applicationAudioSessions.current = project(capture.applicationAudioSessions.current);
  const videoElements = useRef(elements.videoElements.current);
  videoElements.current = project(elements.videoElements.current);
  // Browser sources replace their image on every frame without rendering, so project it when read.
  const rawImageElements = elements.imageElements;
  const imageElements = useMemo<RefObject<Map<string, HTMLImageElement>>>(() => ({
    get current() { return project(rawImageElements.current); },
  }), [project, rawImageElements]);
  const mediaElements = useRef(elements.mediaElements.current);
  mediaElements.current = project(elements.mediaElements.current);
  const previewMediaElements = useRef(new Map<string, HTMLMediaElement>());
  previewMediaElements.current = project(elements.previewMediaElements);
  const previewMediaPlaybackStates = projectRuntimeRecord(project, elements.previewMediaPlaybackStates);
  const runtimeMeterLevels = capture.meterLevels;
  const meterLevels = useMemo(() => projectMeterLevels(runtimeMeterLevels, (levels) => projectRuntimeRecord(project, levels)), [runtimeMeterLevels, project]);
  const mediaPlaybackStates = projectRuntimeRecord(project, capture.mediaPlaybackStates);
  return { runtimes, applicationAudioInputs, applicationAudioSessions, videoElements, imageElements, mediaElements, previewMediaElements, previewMediaPlaybackStates, meterLevels, mediaPlaybackStates };
}
