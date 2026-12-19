// Structural sharing for undo history. An edit clones the project so mutators
// can assign freely, then `shareStructure` swaps every subtree that is
// deep-equal to the previous revision back to the previous object. The undo
// stack therefore holds one new object per *changed* path instead of a full
// copy of the project per step, so 200 steps over a long lyric sheet cost
// roughly the changed cues, not 200 x every cue.
type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function idOf(value: unknown): string | null {
  return isPlainObject(value) && typeof value.id === 'string' ? value.id : null;
}

/** `next`, with every subtree deep-equal to `previous` replaced by the `previous` reference. */
export function shareStructure<T>(previous: unknown, next: T): T {
  if (previous === (next as unknown)) return next;

  if (Array.isArray(next)) {
    if (!Array.isArray(previous)) return next;
    // Items with ids (cues) are matched by id so a re-sort keeps sharing.
    const byId = new Map<string, unknown>();
    for (const item of previous) {
      const id = idOf(item);
      if (id !== null) byId.set(id, item);
    }
    let identical = previous.length === next.length;
    const shared = next.map((item: unknown, index: number) => {
      const id = idOf(item);
      const counterpart = id !== null ? byId.get(id) : previous[index];
      const result = shareStructure(counterpart, item);
      if (result !== previous[index]) identical = false;
      return result;
    });
    return (identical ? previous : shared) as T;
  }

  if (isPlainObject(next)) {
    if (!isPlainObject(previous)) return next;
    const keys = Object.keys(next);
    let identical = keys.length === Object.keys(previous).length;
    const shared: PlainObject = {};
    for (const key of keys) {
      const result = shareStructure(previous[key], next[key]);
      if (result !== previous[key] || !(key in previous)) identical = false;
      shared[key] = result;
    }
    return (identical ? previous : shared) as T;
  }

  return next;
}
