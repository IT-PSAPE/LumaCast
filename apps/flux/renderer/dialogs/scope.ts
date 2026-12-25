import type { Photo } from '@lumacast/photo-model';
import type { State } from '../state/store';
import { counts, severalChosen, shootPhotos, targets } from '../state/view';

/** Which photos of the open shoot a longer job is for. */
export type Scope = 'picks' | 'selected' | 'all';

/** "All" leaves the rejects out: nobody wants those delivered. Always in the order shown, which is the order they are numbered in. */
export function scopePhotos(state: State, scope: Scope, exactly = false): readonly Photo[] {
  if (scope !== 'selected') return shootPhotos(state).filter(({ flag }) => (scope === 'picks' ? flag === 'pick' : flag !== 'reject'));
  const several = exactly ? [] : severalChosen(state), ids = new Set((several.length ? several : targets(state)).map(({ id }) => id));
  return shootPhotos(state).filter(({ id }) => ids.has(id));
}
/** What a person most likely means: the photos they selected, else their picks, else everything. */
export function likelyScope(state: State): Scope {
  if (severalChosen(state).length) return 'selected';
  return counts(state).picks ? 'picks' : 'all';
}
