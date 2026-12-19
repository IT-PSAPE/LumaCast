import type { ShortcutActionId } from './shortcuts';
import { WORKBENCH_MODE_MENU, WORKBENCH_SHORTCUT_MODES, type AppMenuCommandId, type AppMenuState } from './app-menu';
import { fileCommandForEvent } from './file-shortcuts';
import { hasPrimaryModifier } from './shortcut-matching';

// Only chords actually displayed on native menu items can produce an echo.
// Bare keys belong to focused controls and never register as menu accelerators.
export function menuCommandForEvent(
  event: KeyboardEvent, platform: 'darwin' | 'other' = 'other', mode: AppMenuState['workbenchMode'] = 'show',
): AppMenuCommandId | null {
  if (event.isComposing || event.key === 'Dead' || event.getModifierState?.('AltGraph')
    || !hasPrimaryModifier(event, platform) || event.altKey) return null;
  const file = fileCommandForEvent(event, platform, mode);
  if (file) return file;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'edit.redo' : 'edit.undo';
  if (event.shiftKey) return null;
  if (/^[1-7]$/.test(key)) return WORKBENCH_MODE_MENU[WORKBENCH_SHORTCUT_MODES[Number(key) - 1]].commandId;
  if (key === '/') return 'app.openShortcuts';
  if (key === ',') return 'app.openSettings';
  if (key === 'c') return 'edit.copy';
  if (key === 'x') return 'edit.cut';
  if (key === 'v') return 'edit.paste';
  if (key === 'd') return 'edit.duplicate';
  if (key === 'a') return 'edit.selectAll';
  if (key === 'k') return 'view.openCommandPalette';
  return null;
}

export const SHORTCUT_TO_MENU_COMMAND: Readonly<
  Partial<Record<ShortcutActionId, AppMenuCommandId>>
> = {
  copySelection: 'edit.copy',
  cutSelection: 'edit.cut',
  pasteSelection: 'edit.paste',
  duplicateSelection: 'edit.duplicate',
  undo: 'edit.undo',
  globalUndo: 'edit.undo',
  redo: 'edit.redo',
  globalRedo: 'edit.redo',
  openCommandPalette: 'view.openCommandPalette',
  openShortcuts: 'app.openShortcuts',
  openSettings: 'app.openSettings',
};

const DEFAULT_TTL_MS = 300;

export interface MenuCommandClaimRegistryOptions {
  now?: () => number;
  ttlMs?: number;
}

export interface MenuCommandClaimRegistry {
  claim(commandId: AppMenuCommandId): void;
  claimForShortcut(actionId: ShortcutActionId): void;
  consume(commandId: AppMenuCommandId): boolean;
  reset(): void;
}

export function createMenuCommandClaimRegistry(
  options: MenuCommandClaimRegistryOptions = {},
): MenuCommandClaimRegistry {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const claims = new Map<AppMenuCommandId, number>();

  return {
    claim(commandId: AppMenuCommandId): void {
      claims.set(commandId, now());
    },
    claimForShortcut(actionId: ShortcutActionId): void {
      const commandId = SHORTCUT_TO_MENU_COMMAND[actionId];
      if (commandId) claims.set(commandId, now());
    },
    consume(commandId: AppMenuCommandId): boolean {
      const claimedAt = claims.get(commandId);
      if (claimedAt === undefined) return false;
      claims.delete(commandId);
      return now() - claimedAt <= ttlMs;
    },
    reset(): void {
      claims.clear();
    },
  };
}

export const menuCommandClaimRegistry = createMenuCommandClaimRegistry();
