import { cloneElements, type GroupElementPayload, type SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { sameElementState } from './element-context-utils';

export { cloneElement, cloneElements } from '@lumacast/composition';

export function collectionSignature<T>(items: T[], sigFn: (item: T) => string): string {
  return JSON.stringify(items.map(sigFn));
}

/**
 * Lifts `id` out of `items` and reinserts it at `toIndex` — the same
 * remove-then-insert semantics the `set…Order` IPC ops use, so a staged
 * collection and the database agree on what a drop index means. Returns the
 * same array reference when nothing would move.
 */
export function moveStagedItem<T extends { id: string }>(items: T[], id: string, toIndex: number): T[] {
  const fromIndex = items.findIndex((item) => item.id === id);
  if (fromIndex === -1) return items;
  const target = Math.max(0, Math.min(toIndex, items.length - 1));
  if (fromIndex === target) return items;
  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(target, 0, moved);
  return next;
}

export function slideElementsSignature(elements: SlideElement[]): string {
  return JSON.stringify(elements);
}

/**
 * An editor's unsaved items, with the saved ones they were built from. That sets the operator's edits apart from
 * others', so `base` never holds an item the operator could not have had in front of them.
 */
export interface Draft<T> {
  items: T[];
  base: T[];
  /** The base as the editor showed it, where a linked theme fills it in. What differs from this is the operator's edit. */
  shown?: T[];
}

type Row = { id: string };
type Same<T> = (a: T, b: T) => boolean;

const byId = <T extends Row>(items: T[]) => new Map(items.map((item) => [item.id, item]));

/**
 * The draft over what is saved now. Items the operator left alone follow the
 * saved ones, including those added or deleted since. `combine` settles an item
 * both changed; without it the operator's wins. Returns the draft's own array
 * when nobody else changed anything.
 */
export function mergeDraft<T extends Row>(
  draft: Draft<T>, persisted: T[], same: Same<T>, combine?: (before: T, mine: T, saved: T) => T,
): T[] {
  if (persisted === draft.base) return draft.items;
  const base = byId(draft.base);
  const saved = byId(persisted);
  const staged = byId(draft.items);
  const shown = byId(draft.shown ?? []);
  let changed = false;
  const merged = draft.items.flatMap((item) => {
    const before = base.get(item.id);
    const now = saved.get(item.id);
    if (before && !now) {
      changed = true;
      return [];
    }
    const start = shown.get(item.id) ?? before;
    if (!start || !now || same(now, item) || (before && same(now, before))) return [item];
    const edited = !same(start, item);
    if (edited && !combine) return [item];
    changed = true;
    return [edited && combine ? combine(start, item, now) : now];
  });
  for (const item of persisted) {
    if (base.has(item.id) || staged.has(item.id)) continue;
    changed = true;
    merged.push(item);
  }
  return changed ? merged : draft.items;
}

/** The items the operator changed that are no longer saved, so their changes are lost. */
export function removedEdits<T extends Row>(draft: Draft<T>, persisted: T[], same: Same<T>): T[] {
  if (persisted === draft.base) return [];
  const saved = byId(persisted);
  const start = new Map([...byId(draft.base), ...byId(draft.shown ?? [])]);
  const base = byId(draft.base);
  return draft.items.filter((item) => base.has(item.id) && !saved.has(item.id) && !same(start.get(item.id)!, item));
}

/**
 * One item two operators changed: this operator's fields where they changed
 * them, the saved ones elsewhere. The same goes for each of its elements.
 */
export function mergeItem<T extends Row & { elements: SlideElement[] }>(before: T, mine: T, saved: T): T {
  const merged = { ...saved };
  for (const key of Object.keys({ ...before, ...mine }) as Array<keyof T>) {
    if (JSON.stringify(mine[key]) !== JSON.stringify(before[key])) merged[key] = mine[key];
  }
  merged.elements = rebaseElements(mine.elements, before.elements, saved.elements);
  return merged;
}

/** An edit of the elements in `from`, made to what the slide or item holds now. */
export function rebaseElements(edited: SlideElement[], from: SlideElement[], now: SlideElement[]): SlideElement[] {
  return mergeDraft({ items: cloneElements(edited), base: from }, now, sameElementState, mergeElement);
}

const ELEMENT_FIELDS = ['x', 'y', 'width', 'height', 'rotation', 'opacity', 'zIndex', 'layer'] as const;
/** Payload fields that only make sense together, so they come from one operator. */
const PAYLOAD_UNITS = [['text', 'format', 'richBody'], ['src', 'mediaAssetId'], ['crop', 'cropFrame']];

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only the fields that differ. Writing the others back could undo what someone else has saved to them. */
export function changedElementFields(current: SlideElement, target: SlideElement): ElementUpdateInput {
  const update: ElementUpdateInput = { id: target.id };
  for (const field of ELEMENT_FIELDS) if (current[field] !== target[field]) Object.assign(update, { [field]: target[field] });
  if (!sameValue(current.payload, target.payload)) update.payload = target.payload;
  if (!sameValue(current.themeOverrideKeys ?? null, target.themeOverrideKeys ?? null)) update.themeOverrideKeys = target.themeOverrideKeys ?? null;
  return update;
}

function mergePayload(before: SlideElement, mine: SlideElement, saved: SlideElement): SlideElement['payload'] {
  const fields = (element: SlideElement): Record<string, unknown> => ({ ...element.payload });
  const [was, wanted, merged] = [fields(before), fields(mine), fields(saved)];
  const keys = new Set([...Object.keys(was), ...Object.keys(wanted)]);
  const units = [...PAYLOAD_UNITS, ...[...keys].filter((key) => key !== 'children' && !PAYLOAD_UNITS.flat().includes(key)).map((key) => [key])];
  for (const unit of units) {
    if (unit.every((key) => sameValue(was[key], wanted[key]))) continue;
    for (const key of unit) {
      if (key in wanted) merged[key] = wanted[key];
      else delete merged[key];
    }
  }
  if (saved.type === 'group') {
    const children = (element: SlideElement) => (element.payload as GroupElementPayload).children ?? [];
    merged.children = rebaseElements(children(mine), children(before), children(saved));
  }
  return merged as unknown as SlideElement['payload'];
}

/** One element two operators changed: this operator's fields where they changed them, the saved ones elsewhere. */
export function mergeElement(before: SlideElement, mine: SlideElement, saved: SlideElement): SlideElement {
  const pins = (element: SlideElement) => new Set(element.themeOverrideKeys ?? []);
  const [was, wanted, merged] = [pins(before), pins(mine), pins(saved)];
  for (const key of wanted) if (!was.has(key)) merged.add(key);
  for (const key of was) if (!wanted.has(key)) merged.delete(key);
  const { payload: _payload, themeOverrideKeys: _pins, ...edited } = changedElementFields(before, mine);
  const element: SlideElement = {
    ...saved,
    ...edited,
    payload: mergePayload(before, mine, saved),
    themeOverrideKeys: merged.size > 0 ? [...merged].sort() : null,
  };
  return sameElementState(saved, element) ? saved : element;
}

/** Unsaved patches after the elements under them changed: only what was edited still covers them. */
export function rebaseElementPatches(
  patches: Record<string, Partial<SlideElement>>, from: SlideElement[], now: SlideElement[],
): Record<string, Partial<SlideElement>> {
  const before = byId(from);
  const next = { ...patches };
  let changed = false;
  for (const element of now) {
    const patch = patches[element.id];
    const start = before.get(element.id);
    if (!patch || !start || sameElementState(start, element)) continue;
    const { id: _id, themeOverrideKeys: _pins, ...edited } = changedElementFields(element, mergeElement(start, { ...start, ...patch }, element));
    changed = true;
    if (Object.keys(edited).length > 0) next[element.id] = edited;
    else delete next[element.id];
  }
  return changed ? next : patches;
}

/** A slide's unsaved elements over the saved ones, field by field where two operators changed the same element. */
export const mergeElementDraft = (draft: Draft<SlideElement>, persisted: SlideElement[]): SlideElement[] => (
  mergeDraft(draft, persisted, sameElementState, mergeElement)
);
