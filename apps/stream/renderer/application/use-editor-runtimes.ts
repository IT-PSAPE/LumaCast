import { useRef, type RefObject } from 'react';
import type { UseCaptureResult } from '../features/capture';
import { projectRuntimeMap, projectRuntimeRecord } from '../canvas/runtime-projection';
import type { StreamSource } from '../../shared/desktop-api';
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
  const runtimes = useRef(capture.runtimes.current);
  runtimes.current = projectRuntimeMap(visibleEditorRuntimeSources, capture.runtimes.current);
  const applicationAudioInputs = useRef(capture.applicationAudioInputs.current);
  applicationAudioInputs.current = projectRuntimeMap(visibleEditorRuntimeSources, capture.applicationAudioInputs.current);
  const applicationAudioSessions = useRef(capture.applicationAudioSessions.current);
  applicationAudioSessions.current = projectRuntimeMap(visibleEditorRuntimeSources, capture.applicationAudioSessions.current);
  const videoElements = useRef(elements.videoElements.current);
  videoElements.current = projectRuntimeMap(visibleEditorRuntimeSources, elements.videoElements.current);
  const imageElements = useRef(elements.imageElements.current);
  imageElements.current = projectRuntimeMap(visibleEditorRuntimeSources, elements.imageElements.current);
  const mediaElements = useRef(elements.mediaElements.current);
  mediaElements.current = projectRuntimeMap(visibleEditorRuntimeSources, elements.mediaElements.current);
  const previewMediaElements = useRef(new Map<string, HTMLMediaElement>());
  previewMediaElements.current = projectRuntimeMap(visibleEditorRuntimeSources, elements.previewMediaElements);
  const previewMediaPlaybackStates = projectRuntimeRecord(visibleEditorRuntimeSources, elements.previewMediaPlaybackStates);
  const meterLevels = projectRuntimeRecord(visibleEditorRuntimeSources, capture.meterLevels);
  const mediaPlaybackStates = projectRuntimeRecord(visibleEditorRuntimeSources, capture.mediaPlaybackStates);
  return { runtimes, applicationAudioInputs, applicationAudioSessions, videoElements, imageElements, mediaElements, previewMediaElements, previewMediaPlaybackStates, meterLevels, mediaPlaybackStates };
}
