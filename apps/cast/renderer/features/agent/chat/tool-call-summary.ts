// What one agent step says in the chat: a sentence naming the real things it
// touches ("Changed text in [Morning Light] on 3 slides"), the question it
// asks when it needs an answer ("Take slide 9 live?"), and the plain lines
// under it. Raw arguments and result JSON never reach the transcript.
//
// Pure: no React, no `window`, no I/O. Everything derives from the `tool_call`
// part, the action's metadata, and the snapshot that turns ids into names.
//
// Every sentence is written once, as an imperative starting with a verb, and
// that verb is conjugated for the step's status: "Take", "Taking", "Took",
// "Couldn’t take". `ActionMetadata.title` has the same shape, so an action
// without a sentence of its own, or whose ids no longer lead anywhere, falls
// back to its title.
import { ACTION_METADATA, type ActionId, type ActionMetadata } from '@lumacast/commands';
import { findObject, findSlideItem } from '@lumacast/protocol';
import type { AgentChangeRow, AgentMessagePart, AgentToolCallStatus, AppSnapshot, NamedObject, ObjectKind } from '@lumacast/protocol';

export type ToolCallPart = Extract<AgentMessagePart, { type: 'tool_call' }>;

/** Words, and the things drawn as chips between them. */
export type Sentence = (string | NamedObject)[];

export type StepIcon = 'search' | 'look' | 'text' | 'add' | 'delete' | 'live' | 'file' | 'edit';

export interface ProjectNames {
  snapshot: AppSnapshot | null;
  /** What "take" would put live now; the action itself carries no slide. */
  selectedSlideId?: string | null;
}

export interface ToolCallSummary {
  icon: StepIcon;
  /** What the step does, did, or is waiting to do. */
  sentence: Sentence;
  /** What went in and what came out, one line each. */
  rows: AgentChangeRow[];
  /** How many more lines there were. */
  hiddenRows: number;
  error: string | null;
}

const SETTLED_STATUSES: ReadonlySet<AgentToolCallStatus> = new Set(['succeeded', 'failed', 'denied', 'cancelled']);

/** Whether the call has reached a terminal state. */
export function isToolCallSettled(status: AgentToolCallStatus): boolean {
  return SETTLED_STATUSES.has(status);
}

/** Whether a step that succeeded may have changed the project or the output. */
export function isChange(part: ToolCallPart): boolean {
  const metadata = ACTION_METADATA[part.actionId as ActionId] as ActionMetadata | undefined;
  return metadata === undefined || metadata.risk !== 'read';
}

// ---------------------------------------------------------------------------
// Verbs
//
// Keyed by a sentence's first word, as [present participle, simple past].
// Every first word in `ACTION_METADATA` titles must have an entry; the test
// file iterates the registry, so an action that introduces a new verb fails
// the suite instead of showing a guess.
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
  Clear: ['Clearing', 'Cleared'],
  Copy: ['Copying', 'Copied'],
  Create: ['Creating', 'Created'],
  Cut: ['Cutting', 'Cut'],
  Delete: ['Deleting', 'Deleted'],
  Detach: ['Detaching', 'Detached'],
  Distribute: ['Distributing', 'Distributed'],
  Duplicate: ['Duplicating', 'Duplicated'],
  Enable: ['Enabling', 'Enabled'],
  Ensure: ['Ensuring', 'Ensured'],
  Export: ['Exporting', 'Exported'],
  Extract: ['Extracting', 'Extracted'],
  Find: ['Finding', 'Found'],
  Get: ['Reading', 'Read'],
  Go: ['Going', 'Went'],
  Group: ['Grouping', 'Grouped'],
  Import: ['Importing', 'Imported'],
  Inspect: ['Inspecting', 'Inspected'],
  Jump: ['Jumping', 'Jumped'],
  List: ['Listing', 'Listed'],
  Look: ['Looking', 'Looked'],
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

/**
 * `overlay.setEnabled`/`output.setEnabled` are the only two actions whose
 * title ("Enable or disable overlay"/"…output") isn't a plain "<Verb>
 * <object>" phrase, so they're resolved from `arguments.enabled` instead of
 * the title text.
 */
const SET_ENABLED_OBJECT: Readonly<Record<string, string>> = {
  'overlay.setEnabled': 'overlay',
  'output.setEnabled': 'output',
};

function lowerFirst(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

/** Puts an imperative sentence into the tense its step is in. */
function conjugate(imperative: Sentence, status: AgentToolCallStatus): Sentence {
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
    // "Slide 9" is a label on its chip and a plain noun inside a sentence.
    return part.kind === 'slide' && index > 0 ? lowerFirst(part.name) : part.name;
  }).join('');
}

// ---------------------------------------------------------------------------
// Arguments and results. Both crossed an LLM tool-call boundary and are only
// ever `unknown`, so every reader answers `null` for a shape it doesn't know.
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : {};
}

const MAX_NAME_LENGTH = 40;
const MAX_ROW_LENGTH = 80;

function clip(value: string, length = MAX_NAME_LENGTH): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function firstText(record: Fields, keys: readonly string[]): string | null {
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
function countPhrase(count: number, pluralNoun: string): string {
  if (count === 0) return `no ${pluralNoun}`;
  return `${count} ${count === 1 ? singularize(pluralNoun) : pluralNoun}`;
}

function changeRowsOf(result: unknown): AgentChangeRow[] {
  const { rows } = fields(result);
  return Array.isArray(rows) ? rows.filter((row): row is AgentChangeRow => text(fields(row).label) !== null) : [];
}

// ---------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------

/** A sentence, or `null` when any of the things it names is unknown. */
function say(words: TemplateStringsArray, ...parts: (string | NamedObject | null)[]): Sentence | null {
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

const ELEMENT_NOUNS: Readonly<Record<string, string>> = {
  text: 'text', image: 'an image', video: 'a video', shape: 'a shape', group: 'a group',
};

/** Reads one step's arguments and result as named things. */
function reader(part: ToolCallPart, names: ProjectNames) {
  const { snapshot } = names;
  const args = fields(part.arguments);
  const result = fields(part.result);
  const rows = changeRowsOf(part.result);

  const slideOfElement = (id: unknown) => snapshot?.slideElements.find((element) => element.id === id)?.slideId ?? null;

  /** The thing an argument names: an id, or a reference holding one. */
  function object(key: string): NamedObject | null {
    const value = args[key];
    return findObject(snapshot, typeof value === 'string' ? value : fields(value).id);
  }
  /** A row the change reported by name, for things that did not exist before or no longer do. */
  function reported(kind: ObjectKind): NamedObject | null {
    return rows[0] && rows[0].before === undefined && rows[0].after === undefined ? { kind, id: '', name: rows[0].label } : null;
  }
  function quoted(key: string): string | null {
    const value = text(args[key]);
    return value && `“${clip(value)}”`;
  }
  function file(key: string): string | null {
    return text(args[key])?.split(/[\\/]/).pop() || null;
  }
  function count(key: string, pluralNoun: string): string | null {
    const value = args[key];
    return Array.isArray(value) ? countPhrase(value.length, pluralNoun) : null;
  }
  /** The slide a playback action names by id or position, or says it landed on. */
  function slide(): NamedObject | null {
    const named = findObject(snapshot, args.slideId ?? result.slideId);
    if (named) return named;
    const index = args.index ?? result.index;
    return typeof index === 'number' ? { kind: 'slide', id: '', name: `Slide ${index + 1}` } : null;
  }
  function renamed(key: string, to: string): Sentence | null {
    const target = object(key);
    const before = rows.find((row) => row.before !== undefined)?.before;
    // Once renamed, the snapshot only knows the new name.
    return say`Rename ${target && (before ? { ...target, name: before } : target)} to ${quoted(to)}`;
  }
  /** Where a set of slides is: the slide itself, or how many, in which song or presentation. */
  function onSlides(verb: string, ids: (string | null)[]): Sentence | null {
    const unique = [...new Set(ids.filter((id): id is string => id !== null))];
    if (unique.length === 0) return null;
    if (unique.length === 1) return say`${verb} on ${findObject(snapshot, unique[0])}`;
    const items = unique.map((id) => findSlideItem(snapshot, id));
    const item = items.every((candidate) => candidate?.id === items[0]?.id) ? items[0] : null;
    const slides = countPhrase(unique.length, 'slides');
    return item ? say`${verb} in ${item} on ${slides}` : say`${verb} on ${slides}`;
  }
  /** Every element write in the call, with the slide it lands on. */
  function elementWrites() {
    const list = Array.isArray(args.inputs) ? args.inputs : Array.isArray(args.elements) ? args.elements : [part.arguments];
    return list.map(fields).map((input) => ({
      input,
      slideId: text(input.slideId) ?? slideOfElement(input.id ?? input.elementId),
      writesText: text(fields(input.payload).text) !== null || fields(input.payload).richBody !== undefined || input.runs !== undefined || text(input.text) !== null,
    }));
  }
  return { args, result, snapshot, names, object, reported, quoted, file, count, slide, renamed, onSlides, elementWrites, slideOfElement };
}

type Reader = ReturnType<typeof reader>;

function changeElements(r: Reader): Sentence | null {
  const writes = r.elementWrites();
  const ids = writes.map((write) => write.slideId);
  if (writes.some((write) => write.writesText)) return r.onSlides('Change text', ids);
  return r.onSlides(`Change ${countPhrase(writes.length, 'elements')}`, ids);
}

function addElements(r: Reader): Sentence | null {
  const writes = r.elementWrites();
  const noun = writes.length === 1 ? ELEMENT_NOUNS[String(writes[0].input.type)] ?? null : countPhrase(writes.length, 'elements');
  const slides = new Set(writes.map((write) => write.slideId));
  return slides.size === 1 ? say`Add ${noun} to ${findObject(r.snapshot, writes[0].slideId)}` : noun === null ? null : r.onSlides(`Add ${noun}`, [...slides]);
}

const arrange = (verb: string) => (r: Reader) => {
  const ids = Array.isArray(r.args.elementIds) ? r.args.elementIds : [];
  return ids.length === 0 ? null : r.onSlides(`${verb} ${countPhrase(ids.length, 'elements')}`, ids.map(r.slideOfElement));
};
const takeLive = (r: Reader) => say`Take ${r.slide()} live`;
const deleteElements = (r: Reader) => {
  const ids = Array.isArray(r.args.ids) ? r.args.ids : [r.args.id];
  return say`Delete ${countPhrase(ids.length, 'elements')} from ${findObject(r.snapshot, r.slideOfElement(ids[0]))}`;
};

const SENTENCES: Partial<Record<ActionId, (r: Reader) => Sentence | null>> = {
  'slide.take': (r) => say`Take ${findObject(r.snapshot, r.result.slideId ?? r.names.selectedSlideId)} live`,
  'slide.activate': takeLive,
  'slide.jumpTo': takeLive,
  'slide.select': (r) => say`Select ${r.slide()}`,
  'slide.get': (r) => say`Look at ${r.object('slideId')}`,
  'slide.render': (r) => say`Look at ${r.object('slideId')} to check the fit`,
  'slide.renderContactSheet': (r) => {
    const first = Array.isArray(r.args.slideIds) ? r.args.slideIds[0] : null;
    return say`Look at ${r.count('slideIds', 'slides')} in ${findSlideItem(r.snapshot, first)}` ?? say`Look at ${r.count('slideIds', 'slides')}`;
  },
  // A new slide always goes to the end; there is no position to give.
  'slide.create': (r) => say`Add ${r.reported('slide')} at the end`
    ?? say`Add a slide to ${r.object('presentationId') ?? r.object('lyricId')}`,
  'slide.delete': (r) => {
    const slide = r.object('slideId');
    return say`Delete ${findSlideItem(r.snapshot, r.args.slideId)} ${slide && lowerFirst(slide.name)}` ?? say`Delete ${r.reported('slide')}`;
  },
  'slide.setOrder': (r) => say`Move ${r.object('slideId')}`,
  'slide.updateNotes': (r) => say`Change notes on ${r.object('slideId')}`,
  'slide.updateBackground': (r) => say`Change the background of ${r.object('slideId')}`,
  'slideTag.assign': (r) => say`Assign ${r.object('tagId')} to ${r.count('slideIds', 'slides')}`,

  'item.get': (r) => say`Read ${r.object('ref')}`,
  'item.create': (r) => say`Create ${r.reported(r.args.type === 'lyric' ? 'lyric' : 'presentation') ?? r.quoted('title')}`,
  'item.duplicate': (r) => say`Duplicate ${r.object('id')}`,
  'item.rename': (r) => r.renamed('ref', 'title'),
  'item.move': (r) => say`Move ${r.object('ref')} ${text(r.args.direction)}`,
  'item.delete': (r) => say`Delete ${r.object('ref') ?? r.reported(fields(r.args.ref).type === 'lyric' ? 'lyric' : 'presentation')}`,
  'item.applyTheme': (r) => say`Apply ${r.object('themeId')} to ${r.object('itemRef')}`,
  'item.detachTheme': (r) => say`Detach the theme from ${r.object('itemRef')}`,
  'lyric.setBlankSlides': (r) => say`Set blank slides in ${r.object('lyricId')}`,

  'element.setRichText': (r) => r.onSlides('Change text', [r.slideOfElement(r.args.elementId)]),
  'element.update': changeElements,
  'element.updateMany': changeElements,
  'element.create': addElements,
  'element.createMany': addElements,
  'element.delete': deleteElements,
  'element.deleteMany': deleteElements,
  'element.group': arrange('Group'),
  'element.align': arrange('Align'),
  'element.distribute': arrange('Distribute'),

  'playlist.create': (r) => say`Create ${r.reported('playlist') ?? r.quoted('name')}`,
  'playlist.rename': (r) => r.renamed('id', 'name'),
  'playlist.setIcon': (r) => say`Set the icon of ${r.object('id')}`,
  'playlist.setOrder': (r) => say`Move ${r.object('playlistId')}`,
  'playlist.addItem': (r) => say`Add ${r.object('itemRef')} to ${r.object('playlistId')}`,
  'playlist.moveRow': (r) => say`Move ${r.object('rowId')}`,
  'playlist.removeRow': (r) => say`Remove ${r.object('rowId') ?? r.reported('separator')}`,
  'separator.create': (r) => say`Add ${r.quoted('label')} to ${r.object('playlistId')}`,
  'separator.rename': (r) => r.renamed('id', 'label'),

  'overlay.applyTheme': (r) => say`Apply ${r.object('themeId')} to ${r.object('overlayId')}`,
  'overlay.activate': (r) => say`Show ${r.object('overlayId')}`,
  'mediaLayer.set': (r) => say`Show ${r.object('assetId')}`,
  'overlay.create': (r) => say`Create ${r.reported('overlay') ?? r.quoted('name')}`,
  'theme.create': (r) => say`Create ${r.reported('theme') ?? r.quoted('name')}`,
  'stage.create': (r) => say`Create ${r.reported('stage') ?? r.quoted('name')}`,
  'automation.create': (r) => say`Create ${r.reported('automation') ?? r.quoted('name')}`,
  'timer.create': (r) => say`Create ${r.reported('timer') ?? r.quoted('name')}`,

  'media.import': (r) => say`Import ${r.file('path')}`,
  'media.replaceSource': (r) => say`Replace ${r.object('id')} with ${r.file('path')}`,
  'media.delete': (r) => say`Delete ${r.object('id') ?? r.reported('media')}`,
  'document.extractText': (r) => say`Read ${r.file('path')}`,

  'project.search': (r) => say`Search for ${r.quoted('query')}`,
};

const ID_ARGUMENTS = ['id', 'slideId', 'overlayId', 'stageId', 'timerId', 'automationId', 'themeId', 'playlistId', 'entryId', 'assetId', 'ref'];

/** "Delete stage" with a stage we can name is "Delete [Lobby]". Only for a title that is a verb and one noun. */
function titleSentence(r: Reader, actionId: string, title: string): Sentence {
  const setEnabled = SET_ENABLED_OBJECT[actionId];
  if (setEnabled !== undefined) {
    const { enabled } = r.args;
    const verb = enabled === true ? 'Enable' : enabled === false ? 'Disable' : 'Toggle';
    const target = r.object('overlayId') ?? r.quoted('name');
    return (setEnabled === 'overlay' ? say`${verb} ${target}` : say`${verb} output ${target}`) ?? [`${verb} ${setEnabled}`];
  }
  const words = title.split(' ');
  if (words.length === 2) {
    for (const key of ID_ARGUMENTS) {
      const target = r.object(key);
      if (target) return [`${words[0]} `, target];
    }
    if (words[0] === 'Delete') {
      const gone = r.reported(words[1] as ObjectKind);
      if (gone) return ['Delete ', gone];
    }
  }
  const phrase = [words[0], ...words.slice(1).map((word) => word.toLowerCase())].join(' ');
  const name = firstText(r.args, ['name', 'title', 'label']);
  return [name ? `${phrase} “${clip(name)}”` : phrase];
}

function imperative(part: ToolCallPart, names: ProjectNames): Sentence {
  const metadata = ACTION_METADATA[part.actionId as ActionId] as ActionMetadata | undefined;
  if (!metadata) return [`Run ${part.actionId}`];
  const r = reader(part, names);
  return SENTENCES[metadata.id]?.(r) ?? titleSentence(r, part.actionId, metadata.title);
}

/** The plain question a request asks: "Take slide 9 live?" */
export function approvalQuestion(actionId: string, params: unknown, names: ProjectNames): string {
  const part: ToolCallPart = {
    type: 'tool_call', callId: '', actionId, arguments: params as ToolCallPart['arguments'],
    status: 'awaiting_permission', result: null, error: null, startedAt: null, finishedAt: null,
  };
  return `${sentenceText(imperative(part, names))}?`;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

const OVERVIEW_COUNT_KEYS = [
  'playlists', 'presentations', 'lyrics', 'slides', 'mediaAssets',
  'themes', 'overlays', 'stages', 'automations', 'cues',
] as const;

function overviewRows(result: unknown): AgentChangeRow[] {
  const counts = fields(fields(result).counts);
  return OVERVIEW_COUNT_KEYS.flatMap((key) => {
    const value = counts[key];
    // camelCase count key -> lowercase noun, e.g. "mediaAssets" -> "media assets".
    return typeof value === 'number' && value > 0
      ? [{ label: countPhrase(value, key.replace(/([A-Z])/g, ' $1').toLowerCase()) }] : [];
  });
}

function listRows(result: unknown[]): AgentChangeRow[] {
  return result.flatMap((entry) => {
    const record = fields(entry);
    const label = firstText(record, ['name', 'title', 'label']);
    const snippet = text(record.snippet);
    return label ? [{ label, ...(snippet ? { after: snippet } : {}) }] : [];
  });
}

/** A finished lookup says what it found rather than what it did. */
function foundSentence(part: ToolCallPart, title: string, names: ProjectNames): Sentence | null {
  if (!Array.isArray(part.result)) {
    return title.startsWith('Get ') && part.result === null ? [`Found no ${title.slice(4).toLowerCase()}`] : null;
  }
  if (part.actionId !== 'project.search') return [`Found ${countPhrase(part.result.length, title.slice(title.indexOf(' ') + 1).toLowerCase())}`];
  if (part.result.length === 0) return say`Found nothing for ${text(fields(part.arguments).query) && `“${clip(String(fields(part.arguments).query))}”`}`;
  if (part.result.length > 1) return null;
  const match = fields(part.result[0]);
  const found = findObject(names.snapshot, match.slideId ?? match.id);
  const item = findSlideItem(names.snapshot, match.slideId ?? match.id);
  return item ? say`Found ${found} in ${item.name}` : say`Found ${found}`;
}

const INPUT_LABELS = { text: 'Text', notes: 'Notes', query: 'Search', name: 'Name', title: 'Title', label: 'Label', path: 'File' } as const;

/** What went in, for a step whose result says nothing a person can read. */
function inputRows(args: unknown): AgentChangeRow[] {
  const record = fields(args);
  return (Object.keys(INPUT_LABELS) as (keyof typeof INPUT_LABELS)[]).flatMap((key) => {
    const value = text(record[key]);
    return value ? [{ label: INPUT_LABELS[key], after: key === 'path' ? value.split(/[\\/]/).pop() ?? value : value }] : [];
  });
}

const MAX_ROWS = 6;

function resultRows(part: ToolCallPart): AgentChangeRow[] {
  if (part.actionId === 'project.getOverview') return overviewRows(part.result);
  if (Array.isArray(part.result)) return listRows(part.result);
  return changeRowsOf(part.result);
}

function stepIcon(actionId: string, sentence: Sentence): StepIcon {
  const opening = typeof sentence[0] === 'string' ? sentence[0] : '';
  if (ACTION_METADATA[actionId as ActionId]?.risk === 'broadcast') return 'live';
  if (opening.startsWith('Change text')) return 'text';
  if (/^(Search|List|Find)\b/.test(opening)) return 'search';
  if (/^(Look|Read|Get|Render|Inspect)\b/.test(opening)) return 'look';
  if (/^(Add|Create|Duplicate|Import|Paste)\b/.test(opening)) return 'add';
  if (/^(Delete|Remove|Clear|Reclaim)\b/.test(opening)) return 'delete';
  return ACTION_METADATA[actionId as ActionId]?.risk === 'filesystem' ? 'file' : 'edit';
}

export function summarizeToolCall(part: ToolCallPart, names: ProjectNames): ToolCallSummary {
  const title = (ACTION_METADATA[part.actionId as ActionId] as ActionMetadata | undefined)?.title ?? '';
  const plan = imperative(part, names);
  const sentence = (part.status === 'succeeded' ? foundSentence(part, title, names) : null) ?? conjugate(plan, part.status);
  const output = resultRows(part);
  const rows = output.length > 0 ? output : inputRows(part.arguments);
  return {
    icon: stepIcon(part.actionId, plan),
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
