import type { AgentAppInfo, AgentTools } from '@lumacast/agent-host';
import { plainText } from '@lumacast/kernel';
import type { Commands } from '@lumacast/photo-library';
import { z } from 'zod';
import { agentRules } from '../../shared/assistant-tools';
import type { OnScreen } from '../../shared/assistant-bridge';
import { ShortIds } from '../../shared/short-ids';
import { plural } from '../../shared/text';
import guide from '../../skills/professional-photo-editing/SKILL.md?raw';
import { chatTools } from '../mcp/service';
import { problem, type FluxTool } from '../mcp/tools';
import type { Questions } from './questions';

export const FLUX_ASSISTANT: AgentAppInfo = {
  name: 'LumaFlux',
  preamble: `You are the assistant built into LumaFlux, an app that develops event photos.

Act through the tools you are given; do not describe changes you have not made. Look before you act too, and judge pictures by looking at them, not by their numbers alone.
Exporting and importing may ask the user first. Say what you intend before you do it.
Keep replies short, a sentence or two. Name photos by their file name, never by their id. When a task spans several steps, do all of them in one turn rather than asking the user to confirm each step.

${guide.replace(/^---\n[\s\S]*?\n---\n/, '').trim()}`,
};

/** JSON Schema as every provider takes it: some refuse `prefixItems`, which only a pair of numbers uses here. */
export function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _version, ...json } = z.toJSONSchema(schema, {
    io: 'input',
    override: ({ jsonSchema }) => {
      const { prefixItems } = jsonSchema;
      if (!prefixItems) return;
      delete jsonSchema.prefixItems;
      Object.assign(jsonSchema, { items: prefixItems[0], minItems: prefixItems.length, maxItems: prefixItems.length });
    },
  });
  return json;
}

const MOST_NAMED = 100;
/** Names come from files and people: one line each, and never more than a name. */
const quoted = (name: string | undefined) => `"${plainText(name, 200).replace(/"/g, '\'')}"`;

/** What the window shows, with the ids the tools take. */
export function describeScreen({ service }: Pick<Commands, 'service'>, { view, shoot, photo, selected }: OnScreen): string | null {
  const { shoots } = service.state(), photos = service.allPhotos();
  const open = shoots.find(({ id }) => id === shoot);
  if (!open) return shoots.length ? null : 'On screen: an empty library.';
  const names = new Map(photos.map(({ id, name }) => [id, name])), ids = new ShortIds(names.keys(), 'photo');
  const named = (id: string) => `${ids.short(id)} ${quoted(names.get(id))}`;
  const chosen = selected.filter((id) => names.has(id));
  return [
    `On screen: ${view === 'edit' ? 'Edit' : 'Library'}, shoot ${new ShortIds(shoots.map(({ id }) => id), 'shoot').short(open.id)} ${quoted(open.name)} with ${plural(photos.filter(({ shootId }) => shootId === open.id).length, 'photo')}.`,
    ...(photo && names.has(photo) ? [`Open photo: ${named(photo)}`] : []),
    ...(chosen.length > 1 ? [`Selected: ${chosen.slice(0, MOST_NAMED).map(named).join(', ')}${chosen.length > MOST_NAMED ? ` and ${chosen.length - MOST_NAMED} more` : ''}`] : []),
    'Without a shoot or photos named, the user means these.',
  ].join('\n');
}

/** The same tools outside apps get, called here directly. Each change is one step in the library's own history. */
export function createChatTools({ commands, tools: all, questions, onScreen }: {
  commands: Pick<Commands, 'service'>;
  tools: FluxTool[];
  questions: Pick<Questions, 'ask'>;
  onScreen: () => OnScreen | null;
}): AgentTools {
  const tools = new Map<string, FluxTool>(chatTools(all).map((tool) => [tool.name, tool]));
  const find = (id: string) => {
    const tool = tools.get(id);
    if (!tool) throw new Error(`Unknown tool: ${id}`);
    return tool;
  };
  const definitions = [...tools.values()].map(({ name, looks, description, schema }) => ({ name, ...(looks && { looks }), description, inputSchema: inputSchema(schema) }));
  return {
    rules: agentRules,
    definitions: () => definitions,
    idOf: (name) => (tools.has(name) ? name : null),
    nameOf: (id) => id,
    decode(id, args) {
      const checked = find(id).schema.safeParse(args ?? {});
      if (!checked.success) throw new Error(problem(checked.error));
      return checked.data;
    },
    async request({ principal, actionId, params, decision }, { signal, replySignal = signal, onAllowed }) {
      const tool = find(actionId), args = params as never;
      let alwaysAllow = false;
      try {
        if (decision === 'ask') {
          const asked = { ...params as object, ...await tool.check?.(args) };
          const answer = await questions.ask({ principal, actionId, params: asked }, signal);
          if (answer === 'cancelled') return { outcome: 'cancelled' };
          if (answer === 'no-window') return { outcome: 'failed', error: 'The LumaFlux window was closed before this was answered.' };
          if (answer === 'deny') return { outcome: 'denied', reason: 'user' };
          alwaysAllow = answer === 'always-allow';
          onAllowed?.();
        }
        signal.throwIfAborted();
        const { value, pictures } = await tool.run(args, signal, replySignal);
        return { outcome: 'succeeded', result: value, ...(pictures && { pictures }), ...(alwaysAllow && { alwaysAllow }) };
      } catch (error) {
        if (signal.aborted && error === signal.reason) return { outcome: 'cancelled', ...(alwaysAllow && { alwaysAllow }) };
        return { outcome: 'failed', error: problem(error), ...(alwaysAllow && { alwaysAllow }) };
      }
    },
    describeContext: async () => {
      const screen = onScreen();
      return screen && describeScreen(commands, screen);
    },
  };
}
