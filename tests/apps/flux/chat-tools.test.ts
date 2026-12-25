import { mkdir } from 'node:fs/promises';
import type { AgentPermissionAnswer } from '@lumacast/agent-model';
import { expect, it, vi } from 'vitest';
import { createChatTools, describeScreen, FLUX_ASSISTANT } from '../../../apps/flux/main/assistant/chat-tools';
import { createTools } from '../../../apps/flux/main/mcp/tools';
import type { OnScreen } from '../../../apps/flux/shared/assistant-bridge';
import { Library } from '../../packages/photo-library/support';

vi.mock('electron', () => ({ clipboard: {} }));

const principal = { kind: 'in-app', threadId: 'thread', runId: 'run' } as never;

async function open(answer: AgentPermissionAnswer | 'cancelled' | 'no-window' = 'allow-once') {
  const library = await Library.create();
  for (const n of [1, 2, 3]) await library.shot(`open/Gala/${n}.jpg`);
  await mkdir(library.file('open/out'));
  await mkdir(library.file('elsewhere'));
  await library.run('import_photos', { paths: [library.file('open/Gala')] });
  const ask = vi.fn(async () => answer);
  const screen: OnScreen = { view: 'edit', shoot: library.state.shoots[0]!.id, photo: library.named('2.jpg').id, selected: library.state.photos.map(({ id }) => id) };
  const tools = createChatTools({
    commands: library.commands, questions: { ask }, onScreen: () => screen,
    tools: createTools({ commands: library.commands, thumbnails: { get: async () => new Uint8Array() } }, () => [library.file('open')]),
  });
  const request = (actionId: string, args: unknown, decision: 'auto' | 'ask' = 'auto', signal = new AbortController().signal) =>
    tools.request({ principal, actionId, params: tools.decode(actionId, args), decision, batchId: '' } as never, { signal });
  return { library, tools, ask, screen, request, shoot: screen.shoot! };
}

it('makes each change one ordinary undo step, without asking', async () => {
  const { library, request, ask } = await open();
  const photos = library.state.photos.map(({ id }) => id);
  expect(await request('edit_photos', { edits: [{ photos, patch: { exposure: 0.5 } }] })).toMatchObject({ outcome: 'succeeded' });
  expect(library.named('3.jpg').recipe.exposure).toBe(0.5);
  await library.run('undo');
  expect(library.named('3.jpg').recipe.exposure).toBe(0);
  expect(ask).not.toHaveBeenCalled();
});

it('exports only after a yes', async () => {
  for (const [answer, outcome] of [['deny', { outcome: 'denied', reason: 'user' }], ['cancelled', { outcome: 'cancelled' }], ['no-window', { outcome: 'failed' }]] as const) {
    const { library, request, shoot } = await open(answer);
    expect(await request('export', { shoot, directory: library.file('open/out') }, 'ask')).toMatchObject(outcome);
    expect(library.state.jobs).toEqual([]);
  }
  const { library, request, shoot } = await open('always-allow');
  expect(await request('export', { shoot, directory: library.file('open/out') }, 'ask')).toMatchObject({ outcome: 'succeeded', alwaysAllow: true, result: { done: 3 } });
});

it('does not ask about a folder it may not write to', async () => {
  const { library, request, ask, shoot } = await open();
  expect(await request('export', { shoot, directory: library.file('elsewhere') }, 'ask')).toMatchObject({ outcome: 'failed', error: expect.stringContaining('PATH_DENIED') });
  expect(ask).not.toHaveBeenCalled();
});

it('explains arguments that do not fit', async () => {
  const { tools } = await open();
  expect(() => tools.decode('edit_photos', { edits: [{ photos: ['a'], patch: { exposure: 9 } }] })).toThrow('exposure');
});

it('starts out with the guide, and with what is on screen', async () => {
  const { library, tools, screen } = await open();
  expect(FLUX_ASSISTANT.preamble).toContain('# ');
  expect(FLUX_ASSISTANT.preamble).not.toContain('\n---\n');
  expect(tools.definitions().map(({ name }) => name)).not.toContain('get_editing_guide');
  const said = await tools.describeContext(principal, new AbortController().signal);
  expect(said).toContain('Edit, shoot');
  expect(said).toContain('"Gala" with 3 photos');
  expect(said).toMatch(/Open photo: \S+ 2\.jpg/);
  expect(said).toMatch(/Selected: \S+ 1\.jpg, \S+ 2\.jpg, \S+ 3\.jpg/);
  expect(describeScreen(library.commands, { ...screen, photo: 'gone', selected: ['gone'] })).not.toContain('Open photo');
});
