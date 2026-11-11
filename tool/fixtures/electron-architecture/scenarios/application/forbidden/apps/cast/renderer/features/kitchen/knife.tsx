// Forbidden: only the shell and screens may import apps/cast/application.
import { compositionThing } from '../../../application/composition-root';

export function useKnife(): number {
  return compositionThing;
}
