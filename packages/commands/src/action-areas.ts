// The areas Settings › Assistant groups actions into, so a person can set one
// rule for "Slides and lyrics" instead of 48 separate ones. An area follows
// from an action's domain prefix, so a new action in a known domain is placed
// without another list to maintain.
import type { ActionId } from './action-ids';
import { ACTION_IDS } from './action-registry';

export type ActionAreaId =
  | 'live-output'
  | 'slides'
  | 'overlays'
  | 'timers'
  | 'automations'
  | 'playlists'
  | 'media'
  | 'themes'
  | 'projects'
  | 'app';

export const ACTION_AREAS: readonly { id: ActionAreaId; label: string }[] = [
  { id: 'live-output', label: 'Live output' },
  { id: 'slides', label: 'Slides and lyrics' },
  { id: 'overlays', label: 'Overlays and stage screens' },
  { id: 'timers', label: 'Timers' },
  { id: 'automations', label: 'Automations and cues' },
  { id: 'playlists', label: 'Playlists and items' },
  { id: 'media', label: 'Media' },
  { id: 'themes', label: 'Themes' },
  { id: 'projects', label: 'Projects and files' },
  { id: 'app', label: 'App and navigation' },
];

type ActionDomain<Id extends string = ActionId> = Id extends `${infer Domain}.${string}` ? Domain : never;

const AREA_BY_DOMAIN: Readonly<Record<ActionDomain, ActionAreaId>> = {
  output: 'live-output',
  layer: 'live-output',
  mediaLayer: 'live-output',
  video: 'live-output',
  audio: 'live-output',
  audioSync: 'live-output',
  slide: 'slides',
  element: 'slides',
  lyric: 'slides',
  slideTag: 'slides',
  overlay: 'overlays',
  stage: 'overlays',
  timer: 'timers',
  automation: 'automations',
  cue: 'automations',
  triggerBinding: 'automations',
  schedule: 'automations',
  playlist: 'playlists',
  separator: 'playlists',
  item: 'playlists',
  media: 'media',
  theme: 'themes',
  project: 'projects',
  document: 'projects',
  preview: 'app',
  workbench: 'app',
  commandPalette: 'app',
  lyricEditor: 'app',
  editor: 'app',
  navigation: 'app',
  edit: 'app',
  clipboard: 'app',
  logs: 'app',
};

/**
 * Actions no agent is ever offered, in the chat or over MCP.
 *
 * `project.getSnapshot` returns the entire database — it would blow the
 * context window on the first call and duplicates the read projections that
 * exist precisely to avoid it. The log and clipboard actions read data the
 * user did not put in the conversation (other sessions' logs, whatever they
 * last copied), which is not something a chat turn should be able to
 * exfiltrate on its own initiative.
 */
export const AGENT_WITHHELD_ACTION_IDS: ReadonlySet<ActionId> = new Set<ActionId>([
  'project.getSnapshot',
  'logs.listSessions',
  'logs.readSession',
  'logs.getCurrentPath',
  'logs.getSystemMetrics',
  'clipboard.read',
  'clipboard.write',
]);

export const AGENT_ACTION_IDS: readonly ActionId[] = ACTION_IDS.filter((id) => !AGENT_WITHHELD_ACTION_IDS.has(id));

export function actionArea(actionId: ActionId): ActionAreaId {
  return AREA_BY_DOMAIN[actionId.slice(0, actionId.indexOf('.')) as ActionDomain];
}

/** The actions an agent can be given in one area, in registry order. */
export function agentActionsInArea(area: ActionAreaId): ActionId[] {
  return AGENT_ACTION_IDS.filter((id) => actionArea(id) === area);
}
