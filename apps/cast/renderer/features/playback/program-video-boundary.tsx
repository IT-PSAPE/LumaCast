import { useCallback, type ReactNode } from 'react';
import { useProgramScene } from '../../contexts/canvas/canvas-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { SceneVideoPlayback } from '../../rendering/scene-video-playback';
import { retainNdiAudioElement } from '../../runtime/ndi-audio-capture';

export function ProgramVideoBoundary({ children }: { children: ReactNode }) {
  const scene = useProgramScene();
  const { state: { workbenchMode, programMode, programSingleSurface } } = useWorkbench();
  // Stream leaves LumaCast's program running and audible, as in Show.
  const audible = (workbenchMode === 'show' || workbenchMode === 'stream') && (programMode === 'all' || programSingleSurface === 'program');
  const retainAudioElement = useCallback((
    element: HTMLVideoElement,
    onCaptureConnected: () => void,
    onCaptureDisconnected: () => void,
  ) => (
    retainNdiAudioElement(element, { onCaptureConnected, onCaptureDisconnected })
  ), []);
  return <SceneVideoPlayback scene={scene} surface="show" audible={audible} retainAudioElement={retainAudioElement}>{children}</SceneVideoPlayback>;
}
