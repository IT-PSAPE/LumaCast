import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ACTION_AREAS, AGENT_ACTION_IDS, AGENT_WITHHELD_ACTION_IDS, agentActionsInArea, type ActionId } from '@lumacast/commands';
import { createAgentRules, createDefaultAgentConfig, type AgentPermissionRules, type AgentPrincipal } from '@lumacast/agent-model';
import { agentRules } from '@lumacast/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentConfigStore } from '../../../packages/agent-host/src/agent-config-store';
import { decideAction, hashMcpToken } from '../../../apps/cast/main/agent/permission-policy';

const chat: AgentPrincipal = { kind: 'in-app', threadId: 'thread' };
const outsideApp: AgentPrincipal = { kind: 'mcp', appName: 'Codex' };

let directory = '';
function openStore() {
  directory = mkdtempSync(path.join(tmpdir(), 'cast-agent-rules-'));
  return new AgentConfigStore(directory, agentRules);
}

afterEach(() => {
  vi.restoreAllMocks();
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = '';
});

describe('agent permission rules', () => {
  it('edits freely in the chat but asks before going live, deleting or touching files', () => {
    const config = createDefaultAgentConfig();
    expect(decideAction(config, chat, 'playlist.list')).toBe('auto');
    expect(decideAction(config, chat, 'element.update')).toBe('auto');
    for (const actionId of ['slide.take', 'playlist.delete', 'media.import'] as const) {
      expect(decideAction(config, chat, actionId)).toBe('ask');
    }
  });

  it('asks before every change an outside app makes', () => {
    const config = createDefaultAgentConfig();
    expect(decideAction(config, outsideApp, 'playlist.list')).toBe('auto');
    expect(decideAction(config, outsideApp, 'element.update')).toBe('ask');
    expect(decideAction(config, outsideApp, 'slide.take')).toBe('ask');
  });

  it('never offers withheld actions, whatever the rules say', () => {
    const config = createDefaultAgentConfig();
    for (const actionId of AGENT_WITHHELD_ACTION_IDS) {
      config.permissions.chat[actionId] = 'auto';
      expect(decideAction(config, chat, actionId)).toBe('deny');
    }
  });

  it('keeps an Always Allow after a restart, for that action and rule set only', () => {
    openStore().setPermissions('chat', { 'slide.take': 'auto' });
    const config = new AgentConfigStore(directory, agentRules).load();
    expect(decideAction(config, chat, 'slide.take')).toBe('auto');
    expect(decideAction(config, chat, 'slide.next')).toBe('ask');
    expect(decideAction(config, outsideApp, 'slide.take')).toBe('ask');
  });

  it('stores only rules that differ from the default', () => {
    const store = openStore();
    store.setPermissions('chat', { 'slide.take': 'auto', 'element.update': 'auto', 'playlist.delete': 'deny' });
    expect(store.load().permissions.chat).toEqual({ 'slide.take': 'auto', 'playlist.delete': 'deny' });
    store.setPermissions('chat', { 'slide.take': 'ask' });
    expect(store.load().permissions.chat).toEqual({ 'playlist.delete': 'deny' });
  });

  it('blocks everything when the settings file is damaged', () => {
    const store = openStore();
    const file = path.join(directory, 'agent-config.json');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeFileSync(file, '{');
    const config = store.load();
    expect(config.permissions).toEqual(agentRules.blocked());
    expect(decideAction(config, chat, 'playlist.list')).toBe('deny');
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('{');
  });

  it('hashes keys consistently without storing them', () => {
    expect(hashMcpToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hashMcpToken('different')).not.toBe(hashMcpToken('abc'));
  });
});

describe('tools that came with an update', () => {
  const added: ActionId[] = ['preview.render', 'output.getLive', 'timer.list'];
  const before = AGENT_ACTION_IDS.filter((id) => !added.includes(id));
  const allOf = (ids: readonly string[], decision: 'deny' | 'ask'): AgentPermissionRules => Object.fromEntries(ids.map((id) => [id, decision]));
  const file = () => path.join(directory, 'agent-config.json');
  /** A settings file from before it listed the tools it has seen. */
  function savedBefore(chatRules: AgentPermissionRules, apps: AgentPermissionRules = {}) {
    const store = openStore();
    writeFileSync(file(), JSON.stringify({ ...createDefaultAgentConfig(), permissions: { chat: chatRules, apps } }));
    return store;
  }

  it('stay blocked where everything was blocked, in the chat and for other apps', () => {
    const config = savedBefore(allOf(before, 'deny'), allOf(before, 'deny')).load();
    for (const id of AGENT_ACTION_IDS) {
      expect(decideAction(config, chat, id)).toBe('deny');
      expect(decideAction(config, outsideApp, id)).toBe('deny');
    }
  });

  it('take the rule of their own area only, once, and follow the person from then on', () => {
    const live = agentActionsInArea('live-output').filter((id) => !added.includes(id));
    const store = savedBefore(allOf(live, 'deny'), allOf(live, 'ask'));
    const config = store.load();
    expect(added.map((id) => decideAction(config, chat, id))).toEqual(['auto', 'deny', 'auto']);
    expect(added.map((id) => decideAction(config, outsideApp, id))).toEqual(['auto', 'ask', 'auto']);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ seenTools: [...AGENT_ACTION_IDS], permissions: { chat: { 'output.getLive': 'deny' } } });
    store.setPermissions('chat', { 'output.getLive': 'auto' });
    const saved = readFileSync(file(), 'utf8');
    expect(decideAction(store.load(), chat, 'output.getLive')).toBe('auto');
    expect(readFileSync(file(), 'utf8')).toBe(saved);
  });

  it('keep their default where the person changed nothing, or only some', () => {
    expect(savedBefore({}).load().permissions).toEqual({ chat: {}, apps: {} });
    rmSync(directory, { recursive: true });
    expect(savedBefore({ 'timer.start': 'deny' }).load().permissions.chat).toEqual({ 'timer.start': 'deny' });
  });

  it('are met in every later update too, and never made looser', () => {
    const rules = (ids: string[]) => createAgentRules(ids, (_set, id) => (id.endsWith('delete') ? 'ask' : 'auto'), { areaOf: (id) => id.split('.')[0]!, newToOldFiles: [] });
    openStore();
    const first = new AgentConfigStore(directory, rules(['a.read', 'a.delete', 'b.read', 'b.delete']));
    first.setPermissions('chat', { 'a.read': 'deny', 'a.delete': 'deny', 'b.delete': 'auto' });
    const config = new AgentConfigStore(directory, rules(['a.read', 'a.delete', 'a.look', 'b.read', 'b.delete', 'b.old.delete'])).load();
    expect(config.permissions.chat).toEqual({ 'a.read': 'deny', 'a.delete': 'deny', 'a.look': 'deny', 'b.delete': 'auto' });
  });
});

describe('looking at designs and media', () => {
  const look = (...types: string[]) => ({ items: types.map((type) => ({ type, id: 'x' })) });

  it.each(['media', 'theme', 'overlay', 'stage'] as const)('follows the rule for reading %s, when that is what it shows', (type) => {
    const config = createDefaultAgentConfig();
    config.permissions.apps[`${type}.list`] = 'deny';
    config.permissions.chat[`${type}.list`] = 'ask';
    const others = ['media', 'theme', 'overlay', 'stage'].filter((other) => other !== type);
    expect(decideAction(config, outsideApp, 'preview.render', look(...others, type))).toBe('deny');
    expect(decideAction(config, chat, 'preview.render', look(type))).toBe('ask');
    expect(decideAction(config, outsideApp, 'preview.render', look(...others))).toBe('auto');
  });

  it('is blocked with the area it shows, takes the strictest, and keeps its own rule', () => {
    const config = createDefaultAgentConfig();
    for (const area of ACTION_AREAS.filter(({ id }) => id === 'media')) for (const id of agentActionsInArea(area.id)) config.permissions.chat[id] = 'deny';
    config.permissions.chat['theme.list'] = 'ask';
    expect(decideAction(config, chat, 'preview.render', look('theme', 'media'))).toBe('deny');
    expect(decideAction(config, chat, 'preview.render', look('theme', 'overlay'))).toBe('ask');
    config.permissions.chat['preview.render'] = 'deny';
    expect(decideAction(config, chat, 'preview.render', look('overlay'))).toBe('deny');
  });

  it('no longer asks after Always Allow', () => {
    const store = openStore();
    store.setPermissions('chat', { 'media.list': 'ask', 'theme.list': 'ask', 'stage.list': 'deny' });
    store.setPermissions('chat', agentRules.alwaysAllow(store.load().permissions, 'chat', 'preview.render', look('media', 'overlay')));
    expect(store.load().permissions.chat).toEqual({ 'theme.list': 'ask', 'stage.list': 'deny' });
    expect(decideAction(store.load(), chat, 'preview.render', look('media'))).toBe('auto');
  });
});
