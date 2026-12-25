import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentConfigStore } from '@lumacast/agent-host';
import { createDefaultAgentConfig } from '@lumacast/agent-model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { carryOverSettings } from '../../../apps/flux/main/assistant';
import { agentRules, PERMISSION_AREAS } from '../../../apps/flux/shared/assistant-tools';

vi.mock('electron', () => ({ dialog: {}, clipboard: {} }));

let directory = '';
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'flux-assistant-')); });
afterEach(() => rm(directory, { recursive: true, force: true }));
const open = () => {
  const store = new AgentConfigStore(directory, agentRules);
  carryOverSettings(directory, store);
  return store;
};

it('keeps who may connect and every folder from before the chat, also on a drive that is unplugged', async () => {
  const here = path.join(directory, 'here'), drive = '/Volumes/Not plugged in/Exports';
  await mkdir(here);
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ enabled: true, roots: [drive, here] }));
  expect(open().load()).toMatchObject({ mcp: { enabled: true }, filesystem: { allowedRoots: [drive, here] } });
  // Another change must not lose them either, and the old file is only read once.
  open().update({ instructions: 'Warm skin tones', mcp: { enabled: false } });
  expect(open().load()).toMatchObject({ mcp: { enabled: false }, filesystem: { allowedRoots: [drive, here] }, instructions: 'Warm skin tones' });
  expect(JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')).roots).toEqual([drive, here]);
});

it('lets nothing in when there was nothing to carry over, or it cannot be read', async () => {
  expect(open().load()).toMatchObject({ mcp: { enabled: false }, filesystem: { allowedRoots: [] } });
  await writeFile(path.join(directory, 'settings.json'), '{"enabled": true, "roots": ');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(open().load()).toMatchObject({ mcp: { enabled: false } });
  log.mockRestore();
});

it('lets edits run and asks before files are read or written', () => {
  const { permissions } = open().load();
  for (const who of ['chat', 'apps'] as const) {
    expect(['get_shoot', 'edit_photos', 'undo', 'get_export'].map((tool) => agentRules.permissionFor(permissions, who, tool))).toEqual(['auto', 'auto', 'auto', 'auto']);
    expect(['import', 'export'].map((tool) => agentRules.permissionFor(permissions, who, tool))).toEqual(['ask', 'ask']);
  }
});

it('keeps looking at exported files blocked for someone who had blocked looking', async () => {
  const look = ['list_shoots', 'get_shoot', 'contact_sheet', 'check_photo', 'suggest'];
  const { seenTools: _seenTools, ...before } = { ...createDefaultAgentConfig(), permissions: { chat: Object.fromEntries(look.map((tool) => [tool, 'deny'])), apps: {} } };
  await writeFile(path.join(directory, 'agent-config.json'), JSON.stringify(before));
  const { permissions } = open().load();
  expect(agentRules.permissionFor(permissions, 'chat', 'check_export')).toBe('deny');
  expect(agentRules.permissionFor(permissions, 'apps', 'check_export')).toBe('auto');
  // And it can be blocked by itself.
  expect(PERMISSION_AREAS.find(({ id }) => id === 'look')?.tools.map(({ id }) => id)).toEqual([...look.slice(0, 4), 'check_export', 'suggest']);
});
