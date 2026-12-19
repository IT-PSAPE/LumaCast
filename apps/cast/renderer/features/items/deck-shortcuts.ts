import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { ItemRef } from '@lumacast/composition';
import { itemRefKey } from '../../contexts/use-project-content';

type DeckShortcut = 'duplicate' | 'rename' | 'export';
let target: readonly ItemRef[] | null = null;
let owner: symbol | null = null;
let execute: ((shortcut: DeckShortcut) => boolean) | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: readonly ItemRef[] | null) {
  const previousKey = target?.map(itemRefKey).join(',') ?? null;
  const nextKey = next?.map(itemRefKey).join(',') ?? null;
  if (previousKey === nextKey) return;
  target = next;
  for (const listener of listeners) listener();
}

/** Null means focus is outside the Deck. An empty list means the Deck owns focus without a row. */
export function useDeckShortcutTarget(): readonly ItemRef[] | null {
  return useSyncExternalStore(subscribe, () => target);
}

export function runDeckItemShortcut(shortcut: DeckShortcut): boolean {
  return execute?.(shortcut) ?? false;
}

/** Keep native menu actions aligned with the focused Deck's visible selection. */
export function useDeckShortcutBindings(
  itemRefs: readonly ItemRef[] | null,
  onShortcut: (shortcut: DeckShortcut, refs: readonly ItemRef[]) => boolean,
) {
  const identity = useRef(Symbol('deck'));
  const action = useRef({ itemRefs, onShortcut });
  action.current = { itemRefs, onShortcut };

  useLayoutEffect(() => {
    const id = identity.current;
    return () => {
      if (owner !== id) return;
      owner = null;
      execute = null;
      publish(null);
    };
  }, []);

  useLayoutEffect(() => {
    const id = identity.current;
    if (itemRefs === null) {
      if (owner === id) {
        owner = null;
        execute = null;
        publish(null);
      }
      return;
    }
    owner = id;
    execute = (shortcut) => {
      const current = action.current;
      return current.itemRefs === null ? false : current.onShortcut(shortcut, current.itemRefs);
    };
    publish(itemRefs);
  });
}
