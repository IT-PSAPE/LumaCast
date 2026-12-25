import { createAgentRules, type AgentMcpInstructionFormat, type AgentToolRisk } from '@lumacast/agent-model';
import type { Photo, Shoot } from '@lumacast/photo-model';
import { ShortIds } from './short-ids';
import { lastPathPart, plural } from './text';

// What main and the window both know about the assistant's tools. What each
// does is in main/mcp/tools.ts.

interface ToolFacts { risk: AgentToolRisk; title: string; description: string }

const LOOK = {
  list_shoots: { risk: 'read', title: 'List shoots', description: 'Shoots with their counts, and the selected photos.' },
  get_shoot: { risk: 'read', title: 'Read a shoot', description: 'Its settings, its photos, their flags and measurements.' },
  contact_sheet: { risk: 'read', title: 'Look at a contact sheet', description: 'Many photos at once.' },
  check_photo: { risk: 'read', title: 'Check a photo', description: 'One photo with its numbers.' },
  check_export: { risk: 'read', title: 'Check exported files', description: 'The finished files as they were written.' },
  suggest: { risk: 'read', title: 'Measure starting values', description: 'Suggested light, crop, colour and lens.' },
} as const satisfies Record<string, ToolFacts>;
const EDIT = {
  set_flags: { risk: 'write', title: 'Flag and rate photos', description: 'Picks, rejects and stars.' },
  edit_photos: { risk: 'write', title: 'Edit photos', description: 'Light, colour, crop, masks and repairs.' },
  run_auto: { risk: 'write', title: 'Run Auto', description: 'Picks, straightens, crops and lights a shoot.' },
  undo: { risk: 'write', title: 'Undo and redo', description: 'Takes back the last change, or does it again.' },
} as const satisfies Record<string, ToolFacts>;
const FILES = {
  import: { risk: 'filesystem', title: 'Import photos', description: 'From the folders you allow.' },
  export: { risk: 'filesystem', title: 'Export photos', description: 'To the folders you allow.' },
} as const satisfies Record<string, ToolFacts>;
/** They only tell how something above is going, or how to work, so there is nothing to allow. */
const FOLLOW_UPS = ['get_editing_guide', 'get_import', 'get_auto', 'get_export'] as const;

const TOOLS = { ...LOOK, ...EDIT, ...FILES };
type RuledTool = keyof typeof TOOLS;
export type AssistantTool = RuledTool | (typeof FOLLOW_UPS)[number];

const area = (id: string, label: string, tools: Record<string, ToolFacts>) => ({ id, label, tools: Object.entries(tools).map(([tool, { title, description }]) => ({ id: tool, title, description })) });
/** As Settings lists them. */
export const PERMISSION_AREAS = [area('look', 'Look', LOOK), area('edit', 'Edit', EDIT), area('files', 'Import and export', FILES)];

/** `null` for a tool that is no longer here. */
export function riskOf(tool: string): AgentToolRisk | null {
  if (Object.hasOwn(TOOLS, tool)) return TOOLS[tool as RuledTool].risk;
  return (FOLLOW_UPS as readonly string[]).includes(tool) ? 'read' : null;
}

/** Edits can be undone, so they run. What reads or writes the person's files asks first. */
export const agentRules = createAgentRules(Object.keys(TOOLS), (_ruleSet, tool) => (riskOf(tool) === 'filesystem' ? 'ask' : 'auto'), {
  areaOf: (tool) => PERMISSION_AREAS.find(({ tools }) => tools.some(({ id }) => id === tool))!.id,
  newToOldFiles: ['check_export'],
});

type FlagFilter = 'pick' | 'reject' | 'none' | 'not-rejected';
export const matchesFlag = (photo: Pick<Photo, 'flag'>, filter?: FlagFilter | undefined) =>
  !filter || (filter === 'none' ? !photo.flag : filter === 'not-rejected' ? photo.flag !== 'reject' : photo.flag === filter);

/** As much of the library as naming things takes. */
export interface NamedLibrary {
  shoots: readonly Pick<Shoot, 'id' | 'name'>[];
  photos: readonly Pick<Photo, 'id' | 'name' | 'shootId' | 'flag'>[];
}

const readers = new WeakMap<readonly { id: string }[], ShortIds>();
function idsOf(items: readonly { id: string }[]): ShortIds {
  let known = readers.get(items);
  if (!known) readers.set(items, known = new ShortIds(items.map(({ id }) => id), ''));
  return known;
}

type Args = Record<string, unknown>;
const argsOf = (value: unknown): Args => (typeof value === 'object' && value !== null ? value as Args : {});
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);
const folderName = (path: string) => lastPathPart(path) ?? path;

/** Starts the error of a call that names a folder the person has not opened to assistants. */
export const FOLDER_NOT_ALLOWED = 'PATH_DENIED';

/** What an argument that names a shoot or photos leads to; what is gone is left out. */
export function namedIn(library: NamedLibrary, value: unknown) {
  const args = argsOf(value);
  const found = <T extends { id: string }>(items: readonly T[], ids: string[]): T[] => {
    if (!ids.length) return [];
    const known = idsOf(items);
    const wanted = new Set(ids.flatMap((id) => { try { return [known.find(id)]; } catch { return []; } }));
    return items.filter(({ id }) => wanted.has(id));
  };
  const [shoot] = found(library.shoots, typeof args.shoot === 'string' ? [args.shoot] : []);
  return { args, shoot, photos: (ids: unknown) => found(library.photos, listOf(ids)) };
}

/** The photos an export is about. A whole shoot goes without its rejects. */
export function exportedPhotos(library: NamedLibrary, value: unknown) {
  const { args, shoot, photos } = namedIn(library, value);
  const flag = args.flag as FlagFilter | undefined;
  if (args.photos) return photos(args.photos).filter((photo) => matchesFlag(photo, flag));
  return shoot ? library.photos.filter((photo) => photo.shootId === shoot.id && matchesFlag(photo, flag ?? 'not-rejected')) : [];
}

/** What a request asks the person, in the chat or in their own app. `detail` is the whole path, `row` what must be seen before a yes. */
export function approvalQuestion(tool: string, value: unknown, library: NamedLibrary): { question: string; detail?: string; row?: { label: string; after: string } } {
  const args = argsOf(value);
  if (tool === 'export' && typeof args.directory === 'string') {
    return { question: `Export ${plural(exportedPhotos(library, args).length, 'photo')} to ${folderName(args.directory)}?`, detail: args.directory };
  }
  if (tool === 'import') {
    const paths = listOf(args.paths);
    const from = paths.length === 1 ? folderName(paths[0]!) : `${paths.length} places`;
    // Added by the app: photos of a memory card are copied.
    if (paths.length && typeof args.copyTo === 'string') {
      return { question: `Copy and import ${paths.length === 1 ? from : `from ${from}`}?`, detail: paths.join('\n'), row: { label: 'Copies go to', after: args.copyTo } };
    }
    if (paths.length) return { question: `Import from ${from}?`, detail: paths.join('\n') };
  }
  return { question: `${Object.hasOwn(TOOLS, tool) ? TOOLS[tool as RuledTool].title : 'Continue'}?` };
}

/** What a person pastes into another app. `command` starts the program that app talks to. */
export const connectInstruction = (format: AgentMcpInstructionFormat, command: string): string =>
  format === 'claude-code' ? `claude mcp add lumaflux -- ${command}` : `Add LumaFlux as an MCP server. It is started with the command: ${command}`;
