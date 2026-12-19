// Active workspace commands used by the application menu. Each workspace
// publishes only actions it can currently perform.
export type WorkspaceMenuOwner = 'stream' | 'item-editor' | 'overlay-editor' | 'theme-editor' | 'stage-editor' | 'automation-editor';
export type WorkspaceMenuCommand = 'file.newScene' | 'file.newPlaylist' | 'file.save'
  | 'edit.undo' | 'edit.redo' | 'edit.copy' | 'edit.cut' | 'edit.paste' | 'edit.duplicate' | 'edit.delete' | 'edit.clearSelection' | 'edit.selectAll';

export interface WorkspaceMenu {
  actions: Partial<Record<WorkspaceMenuCommand, () => void | Promise<void>>>;
  ownsHistory?: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
}

interface WorkspaceMenuSnapshot {
  commands: readonly WorkspaceMenuCommand[];
  ownsHistory: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

const menus = new Map<WorkspaceMenuOwner, { menu: WorkspaceMenu; snapshot: WorkspaceMenuSnapshot }>();
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

export function subscribeWorkspaceMenus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getWorkspaceMenu(owner: WorkspaceMenuOwner | null): WorkspaceMenuSnapshot | null {
  return owner ? menus.get(owner)?.snapshot ?? null : null;
}

export function setWorkspaceMenu(owner: WorkspaceMenuOwner, menu: WorkspaceMenu): () => void {
  const previous = menus.get(owner);
  const commands = (Object.keys(menu.actions) as WorkspaceMenuCommand[]).filter((key) => !!menu.actions[key]).sort();
  const undoLabel = menu.undoLabel ?? null;
  const redoLabel = menu.redoLabel ?? null;
  const ownsHistory = menu.ownsHistory ?? false;
  const unchanged = previous && previous.snapshot.undoLabel === undoLabel && previous.snapshot.redoLabel === redoLabel
    && previous.snapshot.ownsHistory === ownsHistory
    && previous.snapshot.commands.join('|') === commands.join('|');
  const entry = {
    menu,
    snapshot: unchanged ? previous.snapshot : { commands, ownsHistory, undoLabel, redoLabel },
  };
  menus.set(owner, entry);
  if (!unchanged) notify();
  return () => {
    if (menus.get(owner) !== entry) return;
    menus.delete(owner);
    notify();
  };
}

export async function runWorkspaceMenuCommand(owner: WorkspaceMenuOwner, command: WorkspaceMenuCommand): Promise<boolean> {
  const action = menus.get(owner)?.menu.actions[command];
  if (!action) return false;
  await action();
  return true;
}
