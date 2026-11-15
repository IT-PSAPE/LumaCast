import type { ReactNode } from 'react';
import { useProgramScene } from '../../contexts/canvas/canvas-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { SceneVideoPlayback } from '../../rendering/scene-video-playback';

export function ProgramVideoBoundary({ children }: { children: ReactNode }) {
  const scene = useProgramScene();
  const { state: { workbenchMode, programMode, programSingleSurface } } = useWorkbench();
  const audible = workbenchMode === 'show' && (programMode === 'all' || programSingleSurface === 'program');
  return <SceneVideoPlayback scene={scene} surface="show" audible={audible}>{children}</SceneVideoPlayback>;
}
