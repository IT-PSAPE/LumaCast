import type { Photo } from '@lumacast/photo-model';
import type { State } from '../state/store';
import { counts, shootPhotos, targets } from '../state/view';

/** Which photos of the open shoot a longer job is for. */
export type Scope = 'picks' | 'selected' | 'all';

/** "All" leaves the rejects out: nobody wants those delivered. */
export function scopePhotos(state: State, scope: Scope): readonly Photo[] {
  if (scope === 'selected') return targets(state);
  return shootPhotos(state).filter(({ flag }) => (scope === 'picks' ? flag === 'pick' : flag !== 'reject'));
}
/** What a person most likely means: the photos they selected, else their picks, else everything. */
export function likelyScope(state: State): Scope {
  if (state.selected.length > 1) return 'selected';
  return counts(state).picks ? 'picks' : 'all';
}
