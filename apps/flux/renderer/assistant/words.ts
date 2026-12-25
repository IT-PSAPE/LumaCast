// What the assistant's steps say in the chat: "Edited 8 photos", "Looked at
// [Gala]", and the plain lines under them. Pure, so it can be tested without a
// window.
import { clip, conjugate, countPhrase, fields, say, summary, text, type NamedObject, type Sentence, type StepIcon, type ToolCallPart, type ToolCallSummary } from '@lumacast/agent-chat';
import type { AgentChangeRow } from '@lumacast/agent-model';
import { adjustmentControls, type Photo } from '@lumacast/photo-model';
import { exportedPhotos, FOLDER_NOT_ALLOWED, namedIn, riskOf, type AssistantTool, type NamedLibrary } from '../../shared/assistant-tools';
import { lastPathPart } from '../../shared/text';

const ICONS: Record<AssistantTool, StepIcon> = {
  list_shoots: 'search', get_shoot: 'search', contact_sheet: 'look', check_photo: 'look', suggest: 'look',
  set_flags: 'edit', edit_photos: 'edit', run_auto: 'edit', undo: 'edit', import: 'file', export: 'file',
  get_editing_guide: 'text', get_import: 'file', get_auto: 'look', get_export: 'file', check_export: 'look',
};

const FIELDS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(adjustmentControls.map(([key, label]) => [key, label])),
  straighten: 'Straighten', crop: 'Crop', curves: 'Curves', mixer: 'Color mixer', grading: 'Color grading', look: 'Look', monochrome: 'Black and white', masks: 'Masks',
};
const signed = (value: number) => (value > 0 ? `+${value}` : String(value).replace('-', '−'));

function change([field, value]: [string, unknown]): string {
  const label = FIELDS[field] ?? field;
  if (value === null || value === false) return `${label} off`;
  return typeof value === 'number' ? `${label} ${signed(value)}` : label;
}

/** One entry of `edit_photos` as a list of what it changes. */
function changes(edit: Record<string, unknown>): string[] {
  return [
    ...(edit.reset ? ['Reset'] : []),
    ...(text(edit.turn) ? [`Turn ${String(edit.turn)}`] : []),
    ...(edit.mirror ? ['Mirror'] : []),
    ...Object.entries(fields(edit.patch)).map(change),
    ...(Array.isArray(edit.heal) ? [countPhrase(edit.heal.length, 'repairs')] : []),
    ...(edit.removeHeals ? ['Repairs off'] : []),
    ...(edit.lens === undefined ? [] : [edit.lens === null ? 'Lens correction off' : 'Lens correction']),
  ];
}

export function summarizeToolCall(part: ToolCallPart, library: NamedLibrary): ToolCallSummary {
  const tool = part.actionId as AssistantTool, result = fields(part.result);
  const { args, shoot, photos } = namedIn(library, part.arguments);
  const shootChip: NamedObject | null = shoot ? { kind: 'shoot', id: shoot.id, name: shoot.name } : null;
  const chip = ({ id, name }: Pick<Photo, 'id' | 'name'>): NamedObject => ({ kind: 'photo', id, name });
  /** One photo by its name, more by how many. */
  const some = (ids: unknown): string | NamedObject | null => {
    if (!Array.isArray(ids)) return null;
    const [only] = photos(ids);
    return ids.length === 1 && only ? chip(only) : countPhrase(ids.length, 'photos');
  };
  const chosen = () => (args.photos ? some(args.photos) : shootChip);
  const folder = (path: unknown) => { const name = lastPathPart(text(path) ?? ''); return name ? clip(name) : null; };
  const count = (key: string, label: string): AgentChangeRow[] => {
    const value = result[key] ?? args[key], size = Array.isArray(value) ? value.length : value;
    return typeof size === 'number' && size > 0 ? [{ label, after: size.toLocaleString('en') }] : [];
  };
  const edits = Array.isArray(args.edits) ? args.edits.map(fields) : [];

  const sentences: Partial<Record<AssistantTool, () => Sentence | null>> = {
    list_shoots: () => ['List shoots'],
    get_shoot: () => say`Read ${shootChip}`,
    contact_sheet: () => say`Look at ${chosen()}${typeof args.page === 'number' && args.page > 1 ? `, page ${args.page}` : ''}`,
    check_photo: () => say`Check ${some([args.photo])}`,
    suggest: () => say`Measure ${some(args.photos)}`,
    set_flags: () => {
      const marked = ['pick', 'reject', 'clear'].flatMap((key) => args[key] ?? []), starred = Array.isArray(args.stars) ? args.stars.flatMap((one) => fields(one).photos ?? []) : [];
      const all = [...new Set([...marked, ...starred])];
      return all.length ? say`Flag ${some(all)}` : null;
    },
    edit_photos: () => {
      const all = [...new Set(edits.flatMap(({ photos: ids }) => (Array.isArray(ids) ? ids : [])))];
      return all.length ? say`Edit ${some(all)}` : null;
    },
    run_auto: () => say`Run Auto on ${chosen()}`,
    undo: () => {
      const label = text(result.label);
      return [`${args.redo ? 'Redo' : 'Undo'} ${label ? `“${clip(label)}”` : 'the last change'}`];
    },
    import: () => (Array.isArray(args.paths) && args.paths.length > 1 ? [`Import from ${args.paths.length} places`] : say`Import from ${folder(Array.isArray(args.paths) ? args.paths[0] : null)}`),
    export: () => {
      const total = typeof result.total === 'number' ? result.total : exportedPhotos(library, args).length;
      return say`Export ${countPhrase(total, 'photos')} to ${folder(args.directory)}`;
    },
    get_editing_guide: () => ['Read the editing guide'],
    get_import: () => ['Check the import'],
    get_auto: () => ['Check Auto'],
    get_export: () => ['Check the export'],
    check_export: () => {
      const file = text(result.file);
      return file ? say`Look at ${clip(lastPathPart(file) ?? file)}` : ['Look at the exported files'];
    },
  };
  /** For photos of a memory card. */
  const copied = (): AgentChangeRow[] => [...(text(result.copiedTo) ? [{ label: 'Copied to', after: String(result.copiedTo) }] : []), ...count('notCopied', 'Not copied')];
  const autoRows = () => [...count('picked', 'Picks'), ...count('rejected', 'Rejects'), ...count('edited', 'Edited')];
  const rows: Partial<Record<AssistantTool, () => AgentChangeRow[]>> = {
    set_flags: () => [
      ...count('pick', 'Picks'), ...count('reject', 'Rejects'), ...count('clear', 'Unflagged'),
      ...(Array.isArray(args.stars) ? args.stars.map(fields).map(({ photos: ids, stars }) => ({ label: countPhrase(Number(stars), 'stars'), after: String(Array.isArray(ids) ? ids.length : 0) })) : []),
    ],
    // One edit needs no line saying which photos; the sentence does.
    edit_photos: () => (edits.length === 1 ? changes(edits[0]!).map((label) => ({ label })) : edits.map((edit) => {
      const target = some(edit.photos) ?? 'Photos';
      return { label: typeof target === 'string' ? target : target.name, after: changes(edit).join(', ') };
    })),
    run_auto: autoRows,
    get_auto: autoRows,
    import: () => [...count('imported', 'Imported'), ...count('returned', 'Found again'), ...count('already', 'Already here'), ...copied()],
    get_import: () => [...count('imported', 'Imported'), ...copied()],
  };

  const known = riskOf(part.actionId) !== null;
  const sentence = (known ? sentences[tool]?.() : null) ?? [FALLBACK[tool] ?? 'Run a step'];
  const said = summary(part, { icon: ICONS[tool] ?? 'edit', sentence: conjugate(sentence, part.status), rows: rows[tool]?.() ?? [] });
  return said.error?.startsWith(FOLDER_NOT_ALLOWED) ? { ...said, error: 'The assistant isn’t allowed to use this folder.', needsSettings: true } : said;
}

/** For what is no longer in the library. */
const FALLBACK: Partial<Record<AssistantTool, string>> = {
  get_shoot: 'Read a shoot', contact_sheet: 'Look at photos', check_photo: 'Check a photo', suggest: 'Measure photos', set_flags: 'Flag photos', edit_photos: 'Edit photos',
  run_auto: 'Run Auto', import: 'Import photos', export: 'Export photos',
};
