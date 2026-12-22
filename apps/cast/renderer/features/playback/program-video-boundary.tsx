import { useCallback, type ReactNode } from 'react';
import { SceneVideoSilenceContext } from '@lumacast/canvas';
import { useProgramScene } from '../../contexts/canvas/canvas-context';
import { useFollowsHost } from '../../contexts/session/session-store';
import { useWorkbench } from '../../contexts/workbench-context';
import { SceneVideoPlayback } from '../../rendering/scene-video-playback';
import { retainNdiAudioElement } from '../../runtime/ndi-audio-capture';

export function ProgramVideoBoundary({ children }: { children: ReactNode }) {
  const scene = useProgramScene();
  const { state: { workbenchMode, programMode, programSingleSurface } } = useWorkbench();
  // Stream leaves LumaCast's program running and audible, as in Show.
  const audible = (workbenchMode === 'show' || workbenchMode === 'stream') && (programMode === 'all' || programSingleSurface === 'program');
  // In a session only the host is heard: slide videos here, overlay videos through the context.
  const silent = useFollowsHost();
  const retainAudioElement = useCallback((
    element: HTMLVideoElement,
    onCaptureConnected: () => void,
    onCaptureDisconnected: () => void,
  ) => (
    retainNdiAudioElement(element, { onCaptureConnected, onCaptureDisconnected })
  ), []);
  return (
    <SceneVideoSilenceContext.Provider value={silent}>
      <SceneVideoPlayback scene={scene} surface="show" audible={audible} silent={silent} retainAudioElement={retainAudioElement}>{children}</SceneVideoPlayback>
    </SceneVideoSilenceContext.Provider>
  );
}
