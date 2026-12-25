import type { Photo } from '@lumacast/photo-model';
import type { State } from '../state/store';
import { counts, severalChosen, shootPhotos, targets } from '../state/view';

/** Which photos of the open shoot a longer job is for. */
export type Scope = 'picks' | 'selected' | 'all';

/** "All" leaves the rejects out: nobody wants those delivered. */
export function scopePhotos(state: State, scope: Scope): readonly Photo[] {
  if (scope === 'selected') { const several = severalChosen(state); return several.length ? several : targets(state); }
  return shootPhotos(state).filter(({ flag }) => (scope === 'picks' ? flag === 'pick' : flag !== 'reject'));
}
/** What a person most likely means: the photos they selected, else their picks, else everything. */
export function likelyScope(state: State): Scope {
  if (severalChosen(state).length) return 'selected';
  return counts(state).picks ? 'picks' : 'all';
}
