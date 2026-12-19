import type { Id } from '@lumacast/kernel';
import { sameSteps, type DraftStep } from './automation-draft';

export interface AutomationEditorDraft {
  automationId: Id;
  name: string;
  description: string;
  steps: DraftStep[];
}

export interface AutomationDraftHistory {
  draft: AutomationEditorDraft | null;
  undo: AutomationEditorDraft[];
  redo: AutomationEditorDraft[];
}

export const EMPTY_DRAFT_HISTORY: AutomationDraftHistory = { draft: null, undo: [], redo: [] };
const HISTORY_LIMIT = 50;

/** The draft and its history are scoped to one automation. */
export function editAutomationDraft(
  history: AutomationDraftHistory,
  base: AutomationEditorDraft,
  edit: (draft: AutomationEditorDraft) => AutomationEditorDraft,
): AutomationDraftHistory {
  const current = history.draft?.automationId === base.automationId ? history : { draft: base, undo: [], redo: [] };
  const previous = current.draft!;
  const next = edit(previous);
  if (next.name === previous.name && next.description === previous.description && sameSteps(next.steps, previous.steps)) return current;
  return { draft: next, undo: [...current.undo, previous].slice(-HISTORY_LIMIT), redo: [] };
}

export function undoAutomationDraft(history: AutomationDraftHistory): AutomationDraftHistory {
  const previous = history.undo.at(-1);
  if (!history.draft || !previous) return history;
  return { draft: previous, undo: history.undo.slice(0, -1), redo: [...history.redo, history.draft] };
}

export function redoAutomationDraft(history: AutomationDraftHistory): AutomationDraftHistory {
  const next = history.redo.at(-1);
  if (!history.draft || !next) return history;
  return { draft: next, undo: [...history.undo, history.draft], redo: history.redo.slice(0, -1) };
}
