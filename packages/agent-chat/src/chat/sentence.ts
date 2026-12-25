// How a step is put into words, whatever the app: a sentence naming the real
// things it touches ("Changed text in [Morning Light] on 3 slides"), and the
// plain lines under it. Raw arguments and result JSON never reach the
// transcript.
//
// Every sentence is written once, as an imperative starting with a verb, and
// that verb is conjugated for the step's status: "Take", "Taking", "Took",
// "Couldn’t take".
import type { AgentChangeRow, AgentMessagePart, AgentToolCallStatus } from '@lumacast/agent-model';

/** Something in the app that a sentence names, drawn as a chip. */
export interface NamedObject {
  kind: string;
  id: string;
  name: string;
  /** The name as it reads in the middle of a sentence, when that differs from the label on its chip. */
  inSentence?: string;
}

export type ToolCallPart = Extract<AgentMessagePart, { type: 'tool_call' }>;

/** Words, and the things drawn as chips between them. */
export type Sentence = (string | NamedObject)[];

export type StepIcon = 'search' | 'look' | 'text' | 'add' | 'delete' | 'live' | 'file' | 'edit';

export interface ToolCallSummary {
  icon: StepIcon;
  /** What the step does, did, or is waiting to do. */
  sentence: Sentence;
  /** What went in and what came out, one line each. */
  rows: AgentChangeRow[];
  /** How many more lines there were. */
  hiddenRows: number;
  error: string | null;
  /** A rule in Settings stopped it, and `error` says which. It is shown at once, with the way there. */
  needsSettings?: true;
}

const SETTLED_STATUSES: ReadonlySet<AgentToolCallStatus> = new Set(['succeeded', 'failed', 'denied', 'cancelled']);

/** Whether the call has reached a terminal state. */
export function isToolCallSettled(status: AgentToolCallStatus): boolean {
  return SETTLED_STATUSES.has(status);
}

// ---------------------------------------------------------------------------
// Verbs
//
// Keyed by a sentence's first word, as [present participle, simple past].
// Every first word an app's sentences start with must have an entry; each
// app's tests go through its tools, so a new verb fails the suite instead of
// showing a guess.
// ---------------------------------------------------------------------------

export const VERB_FORMS: Readonly<Record<string, readonly [participle: string, past: string]>> = {
  Activate: ['Activating', 'Activated'],
  Add: ['Adding', 'Added'],
  Align: ['Aligning', 'Aligned'],
  Apply: ['Applying', 'Applied'],
  Arm: ['Arming', 'Armed'],
  Assign: ['Assigning', 'Assigned'],
  Bring: ['Bringing', 'Brought'],
  Browse: ['Browsing', 'Browsed'],
  Cancel: ['Cancelling', 'Cancelled'],
  Change: ['Changing', 'Changed'],
  Check: ['Checking', 'Checked'],
  Clear: ['Clearing', 'Cleared'],
  Copy: ['Copying', 'Copied'],
  Create: ['Creating', 'Created'],
  Cut: ['Cutting', 'Cut'],
  Delete: ['Deleting', 'Deleted'],
  Detach: ['Detaching', 'Detached'],
  Distribute: ['Distributing', 'Distributed'],
  Duplicate: ['Duplicating', 'Duplicated'],
  Edit: ['Editing', 'Edited'],
  Enable: ['Enabling', 'Enabled'],
  Ensure: ['Ensuring', 'Ensured'],
  Export: ['Exporting', 'Exported'],
  Extract: ['Extracting', 'Extracted'],
  Find: ['Finding', 'Found'],
  Flag: ['Flagging', 'Flagged'],
  Get: ['Reading', 'Read'],
  Go: ['Going', 'Went'],
  Group: ['Grouping', 'Grouped'],
  Import: ['Importing', 'Imported'],
  Inspect: ['Inspecting', 'Inspected'],
  Jump: ['Jumping', 'Jumped'],
  List: ['Listing', 'Listed'],
  Look: ['Looking', 'Looked'],
  Measure: ['Measuring', 'Measured'],
  Move: ['Moving', 'Moved'],
  Nudge: ['Nudging', 'Nudged'],
  Open: ['Opening', 'Opened'],
  Paste: ['Pasting', 'Pasted'],
  Pause: ['Pausing', 'Paused'],
  Play: ['Playing', 'Played'],
  Read: ['Reading', 'Read'],
  Reclaim: ['Reclaiming', 'Reclaimed'],
  Redo: ['Redoing', 'Redid'],
  Remove: ['Removing', 'Removed'],
  Rename: ['Renaming', 'Renamed'],
  Render: ['Rendering', 'Rendered'],
  Reorder: ['Reordering', 'Reordered'],
  Replace: ['Replacing', 'Replaced'],
  Reset: ['Resetting', 'Reset'],
  Restore: ['Restoring', 'Restored'],
  Resume: ['Resuming', 'Resumed'],
  Run: ['Running', 'Ran'],
  Save: ['Saving', 'Saved'],
  Search: ['Searching', 'Searched'],
  Seek: ['Seeking', 'Sought'],
  Select: ['Selecting', 'Selected'],
  Send: ['Sending', 'Sent'],
  Set: ['Setting', 'Set'],
  Show: ['Showing', 'Showed'],
  Start: ['Starting', 'Started'],
  Stop: ['Stopping', 'Stopped'],
  Sync: ['Syncing', 'Synced'],
  Take: ['Taking', 'Took'],
  Toggle: ['Toggling', 'Toggled'],
  Turn: ['Turning', 'Turned'],
  Undo: ['Undoing', 'Undid'],
  Ungroup: ['Ungrouping', 'Ungrouped'],
  Update: ['Updating', 'Updated'],
  Write: ['Writing', 'Wrote'],
};

export function lowerFirst(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

/** Puts an imperative sentence into the tense its step is in. */
export function conjugate(imperative: Sentence, status: AgentToolCallStatus): Sentence {
  const [head, ...rest] = imperative;
  const opening = typeof head === 'string' ? head : '';
  const space = opening.indexOf(' ');
  const verb = space === -1 ? opening : opening.slice(0, space);
  const tail = space === -1 ? '' : opening.slice(space);
  const [participle, past] = VERB_FORMS[verb] ?? [`${verb}ing`, `${verb}ed`];
  const as = (word: string): Sentence => [`${word}${tail}`, ...rest];
  switch (status) {
    case 'awaiting_permission': return imperative;
    case 'succeeded': return as(past);
    case 'failed': return as(`Couldn’t ${lowerFirst(verb)}`);
    case 'denied': return as(`Skipped ${lowerFirst(participle)}`);
    case 'cancelled': return as(`Stopped ${lowerFirst(participle)}`);
    default: return as(participle);
  }
}

/** The sentence as plain words, for labels and announcements. */
export function sentenceText(sentence: Sentence): string {
  return sentence.map((part, index) => {
    if (typeof part === 'string') return part;
    return index > 0 ? part.inSentence ?? part.name : part.name;
  }).join('');
}

// ---------------------------------------------------------------------------
// Arguments and results. Both crossed an LLM tool-call boundary and are only
// ever `unknown`, so every reader answers `null` for a shape it doesn't know.
// ---------------------------------------------------------------------------

export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : {};
}

const MAX_NAME_LENGTH = 40;
const MAX_ROW_LENGTH = 80;

export function clip(value: string, length = MAX_NAME_LENGTH): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

export function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function firstText(record: Fields, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = text(record[key]);
    if (value) return value;
  }
  return null;
}

function singularize(noun: string): string {
  return noun.endsWith('s') ? noun.slice(0, -1) : noun;
}

/** `"no playlists"` / `"1 playlist"` / `"4 playlists"`. */
export function countPhrase(count: number, pluralNoun: string): string {
  if (count === 0) return `no ${pluralNoun}`;
  return `${count} ${count === 1 ? singularize(pluralNoun) : pluralNoun}`;
}

/** A sentence, or `null` when any of the things it names is unknown. */
export function say(words: TemplateStringsArray, ...parts: (string | NamedObject | null)[]): Sentence | null {
  const sentence: Sentence = [];
  const push = (part: string | NamedObject) => {
    const last = sentence.length - 1;
    if (typeof part === 'string' && typeof sentence[last] === 'string') sentence[last] += part;
    else if (part !== '') sentence.push(part);
  };
  push(words[0]);
  for (const [index, part] of parts.entries()) {
    if (part === null) return null;
    push(part);
    push(words[index + 1]);
  }
  return sentence;
}

const MAX_ROWS = 6;

/** Puts a step's words together, cut to a length that fits. */
export function summary(part: ToolCallPart, { icon, sentence, rows }: Pick<ToolCallSummary, 'icon' | 'sentence' | 'rows'>): ToolCallSummary {
  return {
    icon,
    sentence,
    rows: rows.slice(0, MAX_ROWS).map(({ label, before, after }) => ({
      label: clip(label),
      ...(before === undefined ? {} : { before: clip(before, MAX_ROW_LENGTH) }),
      ...(after === undefined ? {} : { after: clip(after, MAX_ROW_LENGTH) }),
    })),
    hiddenRows: Math.max(0, rows.length - MAX_ROWS),
    // The user's own "Block" needs no explaining back to them.
    error: part.status === 'failed' || (part.status === 'denied' && !/by the user/i.test(part.error ?? '')) ? part.error : null,
  };
}
