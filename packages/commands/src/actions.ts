// The canonical action vocabulary shared by every command surface — keyboard
// shortcuts, the native app menu, the command palette, the in-app agent, and
// the MCP server. This resolves `TODO(commands-canonical-ids)`: rather than a
// third partially-overlapping vocabulary, `ActionId` is the one space the
// others map into.
//
// Risk classes drive the permission matrix an agent principal is granted. They
// describe the *worst* consequence of an action, not its typical one: a
// mutation that can put pixels in front of an audience is `broadcast` even
// when the outputs happen to be disabled right now.

export type ActionRiskClass =
  /** Query state. No side effects. */
  | 'read'
  /** Create or update content. Reversible through undo. */
  | 'write'
  /** Delete, or otherwise not reversible through routine undo. */
  | 'destructive'
  /** Puts content in front of an audience or changes what is live. */
  | 'broadcast'
  /** Reads from the user's filesystem outside the media library. */
  | 'filesystem';

export const ACTION_RISK_CLASSES: readonly ActionRiskClass[] = ['read', 'write', 'destructive', 'broadcast', 'filesystem'];

/**
 * Where an action's effect is realised. `main` actions are persistence or
 * system operations reachable over the typed IPC contract; `renderer` actions
 * touch live-show or workbench state that only exists in the renderer.
 */
export type ActionExecutionSite = 'renderer' | 'main';

/** One action's hand-written metadata; its id is the table key and its site is the table's. */
interface ActionDraft {
  title: string;
  description: string;
  risk: ActionRiskClass;
  looks?: true;
}

/**
 * Declares one domain table of `ACTION_METADATA`. Every action in a table runs
 * at the same `site`, so the entry's `id` (its key) and `site` are filled in
 * here instead of being repeated on every entry.
 */
export function defineActions<const T extends Record<string, ActionDraft>, S extends ActionExecutionSite>(
  site: S,
  table: T,
): { readonly [K in keyof T & string]: T[K] & { readonly id: K; readonly site: S } } {
  return Object.fromEntries(
    Object.entries(table).map(([id, entry]) => [id, { id, ...entry, site }]),
  ) as { readonly [K in keyof T & string]: T[K] & { readonly id: K; readonly site: S } };
}
