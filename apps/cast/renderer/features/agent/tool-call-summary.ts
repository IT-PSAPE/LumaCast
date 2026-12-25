// What LumaCast's actions say in the chat: a sentence naming the real things a
// step touches ("Changed text in [Morning Light] on 3 slides"), the question it
// asks when it needs an answer ("Take slide 9 live?"), and the plain lines
// under it.
//
// Pure: no React, no `window`, no I/O. Everything derives from the `tool_call`
// part, the action's metadata, and the snapshot that turns ids into names.
//
// `ActionMetadata.title` starts with a verb like every sentence does, so an
// action without a sentence of its own, or whose ids no longer lead anywhere,
// falls back to its title.
import { ACTION_METADATA, type ActionId, type ActionMetadata } from '@lumacast/commands';
import { findObject, findSlideItem } from '@lumacast/protocol';
import { clip, conjugate, countPhrase, fields, firstText, lowerFirst, say, sentenceText, summary, text, type Sentence, type StepIcon, type ToolCallPart, type ToolCallSummary } from '@lumacast/agent-chat';
import type { AgentChangeRow } from '@lumacast/agent-model';
import type { AppSnapshot, NamedObject, ObjectKind } from '@lumacast/protocol';

export interface ProjectNames {
  snapshot: AppSnapshot | null;
  /** What "take" would put live now; the action itself carries no slide. */
  selectedSlideId?: string | null;
}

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

function changeRowsOf(result: unknown): AgentChangeRow[] {
  const { rows } = fields(result);
  return Array.isArray(rows) ? rows.filter((row): row is AgentChangeRow => text(fields(row).label) !== null) : [];
}

// ---------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------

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

const PREVIEW_NOUNS: Readonly<Record<string, string>> = { overlay: 'overlays', theme: 'themes', stage: 'stage layouts', media: 'media files' };

const SENTENCES: Partial<Record<ActionId, (r: Reader) => Sentence | null>> = {
  'slide.take': (r) => say`Take ${findObject(r.snapshot, r.result.slideId ?? r.names.selectedSlideId)} live`,
  'slide.activate': takeLive,
  'slide.jumpTo': takeLive,
  'slide.select': (r) => say`Select ${r.slide()}`,
  'slide.get': (r) => say`Look at ${r.object('slideId')}`,
  'slide.render': (r) => say`Look at ${r.object('slideId')} to check the fit`,
  'slide.renderContactSheet': (r) => {
    if (r.args.itemRef) return say`Look at the slides of ${r.object('itemRef')}`;
    const first = Array.isArray(r.args.slideIds) ? r.args.slideIds[0] : null;
    return say`Look at ${r.count('slideIds', 'slides')} in ${findSlideItem(r.snapshot, first)}` ?? say`Look at ${r.count('slideIds', 'slides')}`;
  },
  'preview.render': (r) => {
    const items = Array.isArray(r.args.items) ? r.args.items : [];
    const [first, second, third] = items.map((item) => findObject(r.snapshot, fields(item).id));
    const named = [null, say`Look at ${first ?? null}`, say`Look at ${first ?? null} and ${second ?? null}`, say`Look at ${first ?? null}, ${second ?? null} and ${third ?? null}`][items.length];
    if (named) return named;
    const counts = Object.entries(PREVIEW_NOUNS).flatMap(([type, noun]) => {
      const { length } = items.filter((item) => fields(item).type === type);
      return length > 0 ? [countPhrase(length, noun)] : [];
    });
    return [`Look at ${new Intl.ListFormat('en-GB').format(counts)}`];
  },
  'output.getLive': (r) => [r.args.screen === 'stage' ? 'Look at the stage screen' : 'Look at what is live'],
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
  return withPlainSlides(SENTENCES[metadata.id]?.(r) ?? titleSentence(r, part.actionId, metadata.title));
}

/** "Slide 9" is a label on its chip and a plain noun inside a sentence. */
function withPlainSlides(sentence: Sentence): Sentence {
  return sentence.map((word) => (typeof word !== 'string' && word.kind === 'slide' ? { ...word, inSentence: lowerFirst(word.name) } : word));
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
  const sentence = item ? say`Found ${found} in ${item.name}` : say`Found ${found}`;
  return sentence && withPlainSlides(sentence);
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
  return summary(part, { icon: stepIcon(part.actionId, plan), sentence, rows });
}
