import { useCast } from '@renderer/contexts/app-context';
import { useSlideData } from '@renderer/contexts/slide-context';
import type { ProjectNames } from './tool-call-summary';

/** What turns the ids in a step into the names of real things. */
export function useProjectNames(): ProjectNames {
  const { snapshot } = useCast();
  const { currentSlide } = useSlideData();
  return { snapshot, selectedSlideId: currentSlide?.id ?? null };
}
