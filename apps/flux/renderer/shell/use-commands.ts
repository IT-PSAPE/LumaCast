import { useEffect } from 'react';
import type { AppCommand } from '../../shared/app-command';
import { useAssistantActions } from '../assistant';
import { commandFor, keepsKey, letGo } from '../shortcuts';
import { useSession } from '../state/context';
import type { Session } from '../state/session';
import { brushSize, useStore, type Store, type Tool } from '../state/store';
import { activeRecipe, partOf, shownPhotos } from '../state/view';

/** Keys that change a value again and again while they are held. */
const MOVES = /^(Arrow|Page)/;
const TEXT: Partial<Record<AppCommand, string>> = { undo: 'undo', redo: 'redo', 'select-all': 'selectAll' };

/** Of a mask with several parts it takes the part that is open. */
function removeOpen(store: Store, session: Session): void {
  const { mask, spot, active } = store.get();
  if (!active || (!mask && !spot)) return;
  const open = activeRecipe(store.get())?.masks.find(({ id }) => id === mask);
  if (open && open.parts.length > 1) {
    session.removePart(open.id, partOf(store.get(), open));
    return;
  }
  void session.edit(
    (_photo, recipe) => (mask ? { masks: recipe.masks.filter(({ id }) => id !== mask) } : { spots: recipe.spots.filter(({ id }) => id !== spot) }),
    [active],
  );
  store.set({ mask: null, spot: null });
}

/** One place for what the menu and the keyboard do. */
export function run(command: AppCommand, store: Store, session: Session, extend = false): void {
  const { view, grid, zoom, clipping, compare, prefs, tool } = store.get();
  if (command.startsWith('rate-')) { void session.mark({ rating: Number(command.at(-1)) }); return; }
  if (command.startsWith('tool-')) { const next = command.slice(5) as Tool; session.setTool(next === tool && view === 'edit' ? 'adjust' : next); return; }
  const actions: Partial<Record<AppCommand, () => void>> = {
    'import-photos': () => void session.chooseImport(false),
    'import-folder': () => void session.chooseImport(true),
    export: () => store.set({ dialog: 'export' }),
    auto: () => { session.showLibrary(); store.set({ autoOpen: true }); },
    undo: () => void session.travel('undo'),
    redo: () => void session.travel('redo'),
    'copy-edits': session.copy,
    'paste-edits': () => session.paste(),
    'reset-edits': () => void session.reset(),
    'select-all': () => store.set((state) => ({ selected: shownPhotos(state).map(({ id }) => id) })),
    // In the other tools Delete means the repair or mask that is open, and never the photo.
    remove: () => (tool === 'adjust' ? void session.remove() : removeOpen(store, session)),
    'recently-removed': () => store.set({ dialog: 'removed' }),
    pick: () => void session.mark({ flag: 'pick' }, { advance: true }),
    reject: () => void session.mark({ flag: 'reject' }, { advance: true }),
    unflag: () => void session.mark({ flag: null }),
    next: () => session.go(1, extend),
    previous: () => session.go(-1, extend),
    'view-library': session.showLibrary,
    // Pressed again in Edit it leaves the other tools.
    'view-edit': () => session.setTool('adjust'),
    'toggle-grid': () => { session.showLibrary(); store.set({ grid: view === 'edit' || !grid }); },
    compare: () => store.set({ compare: !compare }),
    'zoom-fit': () => store.set({ zoom: 'fit' }),
    'zoom-full': () => store.set({ zoom: zoom === 'fit' ? { scale: 1, x: 0.5, y: 0.5 } : 'fit' }),
    'toggle-clipping': () => store.set({ clipping: !clipping }),
    'toggle-shoots': () => session.setPrefs({ shoots: !prefs.shoots }),
    'toggle-photos': () => session.setPrefs({ photos: !prefs.photos }),
    'toggle-inspector': () => session.setPrefs({ inspector: !prefs.inspector }),
    settings: () => session.openSettings(),
  };
  actions[command]?.();
}

export function useCommands(): void {
  const store = useStore();
  const session = useSession();
  const { toggle } = useAssistantActions();
  useEffect(() => window.lumaflux.onMenuCommand((command) => {
    // On macOS these keys reach the menu first, also while typing. There they are about the text.
    const text = TEXT[command];
    if (text && document.activeElement?.matches('input:not([type=range], [type=checkbox]), textarea, [contenteditable=true]')) document.execCommand(text);
    else if (command === 'assistant') toggle();
    else run(command, store, session);
  }), [store, session, toggle]);
  useEffect(() => {
    function down(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || keepsKey(event.target, event.key)) return;
      const { view, tool, brush } = store.get();
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (event.key === '\\' && plain) { event.preventDefault(); store.set({ compare: true }); return; }
      // One press closes one thing. The chat, if it is open, waits for the next.
      if (event.key === 'Escape') { if (stepBack()) event.preventDefault(); return; }
      if (event.key === 'Enter' && plain) {
        // A control has its own Enter. Choosing a shape is not the end of cropping, so there Enter is.
        if (event.target instanceof HTMLElement && event.target.closest('button:not([data-photo]), a, [role=button]') && !(tool === 'crop' && event.target.closest('[data-enter-is-done]'))) return;
        event.preventDefault();
        if (tool !== 'adjust') session.setTool('adjust');
        else if (view === 'edit') session.showLibrary();
        else session.showEdit();
        return;
      }
      if ((event.key === '[' || event.key === ']') && plain) {
        store.set({ brush: { ...brush, radius: Math.max(brushSize.smallest, Math.min(brushSize.largest, brush.radius * (event.key === ']' ? 1.2 : 1 / 1.2))) } });
        return;
      }
      if (event.key.toLowerCase() === 'o' && plain && tool === 'masks') { store.set((state) => ({ showMask: !state.showMask })); return; }
      // While cropping, X is about the frame and not about the flag.
      const crops = tool === 'crop' && plain && !event.shiftKey ? { a: session.toggleRatioLock, x: session.swapRatio }[event.key.toLowerCase()] : undefined;
      if (crops) { event.preventDefault(); if (!event.repeat) crops(); return; }
      const command = commandFor(event);
      if (!command) return;
      event.preventDefault();
      // From here on the keys are about photos again.
      if (event.target instanceof HTMLElement && event.target.closest('[data-shoot]')) event.target.blur();
      if (event.repeat && !['next', 'previous', 'undo', 'redo'].includes(command)) return;
      run(command, store, session, event.shiftKey);
    }
    /** Closes the innermost thing that is open, if there is one. */
    function stepBack(): boolean {
      const { view, tool, mask, spot, selected, active, grid, picking } = store.get();
      if (picking) store.set({ picking: false });
      else if (mask || spot) store.set({ mask: null, spot: null });
      else if (tool !== 'adjust') session.setTool('adjust');
      else if (selected.length > 1 && active) store.set({ selected: [active] });
      else if (view === 'library' && !grid) store.set({ grid: true });
      else return false;
      return true;
    }
    // Holding \ shows the original; letting go brings the edit back.
    function up(event: KeyboardEvent) { if (event.key === '\\') store.set({ compare: false }); }
    // Ahead of the controls, so the first change is already part of the held key.
    const hold = (event: KeyboardEvent) => { if (MOVES.test(event.key) && !event.repeat) session.holdKey(true); };
    const end = () => session.holdKey(false);
    const release = (event: KeyboardEvent) => { if (MOVES.test(event.key)) end(); };
    window.addEventListener('keydown', hold, true);
    window.addEventListener('keyup', release, true);
    window.addEventListener('blur', end);
    window.addEventListener('click', letGo);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { end(); window.removeEventListener('keydown', hold, true); window.removeEventListener('keyup', release, true); window.removeEventListener('blur', end); window.removeEventListener('click', letGo); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [store, session]);
}
