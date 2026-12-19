import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { AppMenuCommandId } from '@lumacast/commands';

export type FocusedMenuCommand = Extract<AppMenuCommandId,
  'edit.selectAll' | 'edit.clearSelection' | 'edit.duplicate' | 'edit.delete' | 'edit.copy' | 'edit.cut' | 'edit.paste'>;
type Actions = Partial<Record<FocusedMenuCommand, () => void | Promise<void>>>;
type Registration = {
  root: RefObject<HTMLElement | null>;
  actions: Actions;
  commands: readonly FocusedMenuCommand[];
  acceptsTarget?: (target: HTMLElement) => boolean;
};

const registrations = new Map<symbol, Registration>();
const listeners = new Set<() => void>();
const EMPTY: readonly FocusedMenuCommand[] = [];

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function findRegistration(target: HTMLElement | null): Registration | undefined {
  if (!target) return undefined;
  let found: Registration | undefined;
  for (const entry of registrations.values()) {
    const root = entry.root.current;
    if (root?.contains(target) && entry.acceptsTarget?.(target) !== false
      && (!found || found.root.current?.contains(root))) found = entry;
  }
  return found;
}

export function useFocusedMenuActions(
  root: RefObject<HTMLElement | null>, actions: Actions, acceptsTarget?: (target: HTMLElement) => boolean,
): void {
  const identity = useRef(Symbol('focused-menu'));
  useLayoutEffect(() => {
    const id = identity.current;
    return () => {
      if (registrations.delete(id)) listeners.forEach((listener) => listener());
    };
  }, []);
  useLayoutEffect(() => {
    const id = identity.current;
    const previous = registrations.get(id);
    const commands = (Object.keys(actions) as FocusedMenuCommand[]).filter((key) => !!actions[key]).sort();
    const unchanged = previous && previous.root === root && previous.commands.join('|') === commands.join('|');
    registrations.set(id, { root, actions, commands: unchanged ? previous.commands : commands, acceptsTarget });
    if (!unchanged) listeners.forEach((listener) => listener());
  });
}

export function useFocusedMenuCommands(target: HTMLElement | null): readonly FocusedMenuCommand[] {
  return useSyncExternalStore(subscribe, () => findRegistration(target)?.commands ?? EMPTY);
}

export async function runFocusedMenuCommand(target: HTMLElement | null, command: FocusedMenuCommand): Promise<boolean> {
  const action = findRegistration(target)?.actions[command];
  if (!action) return false;
  await action();
  return true;
}
