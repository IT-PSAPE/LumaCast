import { randomUUID } from "node:crypto";
import type { Photo, Recipe, Shoot, UndoState } from "@lumacast/photo-model";
import { recipeChanges, same } from "./stored-photo.js";

// Undo for the whole library: one ordered stack for this session, whoever made
// the change. A step holds only the fields that changed, or the whole photo
// for one that was removed.

const MAX_STEPS = 200;
type Fields = Partial<Pick<Photo, "rating" | "flag" | "autoLight">> & { recipe?: Partial<Recipe> };
export type Change = { before: Fields; after: Fields } | { removed: Photo } | { added: Photo };
export type Step = {
  id: string;
  label: string;
  group?: string;
  changes: Map<string, Change>;
  /** Shoots the change took out or brought. */
  gone: Shoot[];
  came: Shoot[];
  /** Shoots by id with their name before and after. */
  renamed: Map<string, readonly [string, string]>;
};

/** Null when nothing a person would want back changed. */
export function changeOf(before: Photo | undefined, after: Photo | null): Change | null {
  if (!before) return after && { added: after };
  if (!after) return { removed: before };
  const was: Fields = {}, is: Fields = {};
  const note = (key: "rating" | "flag" | "autoLight") => {
    if (same(before[key], after[key])) return;
    Object.assign(was, { [key]: before[key] });
    Object.assign(is, { [key]: after[key] });
  };
  note("rating");
  note("flag");
  const recipe = recipeChanges(before.recipe, after.recipe);
  if (Object.keys(recipe).length) {
    is.recipe = recipe;
    was.recipe = recipeChanges(after.recipe, before.recipe);
    note("autoLight");
  }
  return Object.keys(is).length ? { before: was, after: is } : null;
}

export class UndoStack {
  private done: Step[] = [];
  private undone: Step[] = [];

  record(step: Omit<Step, "id">) {
    const joined = step.group !== undefined && this.merge(step);
    // Photos still arriving take nothing away from Redo.
    if (!joined || [...step.changes.values()].some((change) => !("added" in change))) this.undone = [];
    if (joined) return;
    this.done.push({ ...step, id: randomUUID() });
    if (this.done.length > MAX_STEPS) this.done.shift();
  }
  /** One gesture, or one run of Auto, is one step. It is not joined across a later change to the same photo, which would undo out of order. */
  private merge(step: Omit<Step, "id">): boolean {
    for (let i = this.done.length - 1; i >= 0; i--) {
      const earlier = this.done[i]!;
      if (earlier.group === step.group) {
        for (const [id, change] of step.changes) {
          const old = earlier.changes.get(id);
          earlier.changes.set(id, old && "before" in old && "before" in change
            ? {
                before: { ...change.before, ...old.before, ...((change.before.recipe || old.before.recipe) && { recipe: { ...change.before.recipe, ...old.before.recipe } }) },
                after: { ...old.after, ...change.after, ...((change.after.recipe || old.after.recipe) && { recipe: { ...old.after.recipe, ...change.after.recipe } }) },
              }
            : change);
        }
        earlier.came.push(...step.came.filter((shoot) => !earlier.came.some(({ id }) => id === shoot.id)));
        earlier.label = step.label;
        return true;
      }
      for (const id of step.changes.keys()) if (earlier.changes.has(id)) return false;
    }
    return false;
  }
  top(direction: "undo" | "redo"): Step | undefined {
    return (direction === "undo" ? this.done : this.undone).at(-1);
  }
  /** Call once the step has been taken back (or done again). */
  moved(direction: "undo" | "redo") {
    if (direction === "undo") this.undone.push(this.done.pop()!);
    else this.done.push(this.undone.pop()!);
  }
  /** Forgets a step that can no longer be taken. */
  drop(direction: "undo" | "redo") {
    (direction === "undo" ? this.done : this.undone).pop();
  }
  state(): UndoState {
    const next = this.top("undo");
    return { undo: next?.label ?? null, redo: this.top("redo")?.label ?? null, step: next?.id ?? null };
  }
}
