import type { MenuEntry } from '@lumacast/ui';
import { keys } from '../shortcuts';
import type { Session } from '../state/session';
import type { State, Store } from '../state/store';

export function editsMenu(copied: State['copied'], session: Session): MenuEntry[] {
  return [
    { id: 'copy', label: 'Copy edits', shortcut: keys('mod+shift+C'), onSelect: session.copy },
    { id: 'paste', label: 'Paste edits', shortcut: keys('mod+shift+V'), disabled: !copied, onSelect: () => session.paste() },
    { id: 'paste-crop', label: 'Paste crop', disabled: !copied, onSelect: () => session.paste(['crop']) },
    { id: 'reset', label: 'Reset edits', shortcut: keys('mod+shift+R'), onSelect: () => void session.reset() },
  ];
}

export function photoMenu(store: Store, session: Session): MenuEntry[] {
  const { copied, selected } = store.get(), several = selected.length > 1;
  return [
    { id: 'pick', label: 'Pick', shortcut: 'P', onSelect: () => void session.mark({ flag: 'pick' }) },
    { id: 'reject', label: 'Reject', shortcut: 'X', onSelect: () => void session.mark({ flag: 'reject' }) },
    { id: 'unflag', label: 'Remove flag', shortcut: 'U', onSelect: () => void session.mark({ flag: null }) },
    { separator: true },
    ...editsMenu(copied, session),
    { separator: true },
    { id: 'export', label: several ? `Export ${selected.length} photos…` : 'Export…', onSelect: () => store.set({ dialog: 'export-selected' }) },
    { id: 'remove', label: several ? `Remove ${selected.length} photos` : 'Remove', danger: true, onSelect: () => void session.remove() },
  ];
}
