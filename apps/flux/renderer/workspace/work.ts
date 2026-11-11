import type { UiStore } from "../store/ui-store";

/** Reports an error as the app notice. */
export function reportError(ui: UiStore, error: unknown) {
  ui.set({ notice: error instanceof Error ? error.message : String(error) });
}

/** Runs `fn`, surfacing any failure as the notice instead of an unhandled rejection. */
export function createSafe(ui: UiStore) {
  return async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      reportError(ui, error);
    }
  };
}
export type Safe = ReturnType<typeof createSafe>;

export const beginWork = (ui: UiStore) => ui.set((s) => ({ pendingWork: s.pendingWork + 1 }));
export const endWork = (ui: UiStore) => ui.set((s) => ({ pendingWork: s.pendingWork - 1 }));
