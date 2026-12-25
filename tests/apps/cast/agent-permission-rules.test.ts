import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AGENT_WITHHELD_ACTION_IDS } from '@lumacast/commands';
import { createDefaultAgentConfig, type AgentPrincipal } from '@lumacast/agent-model';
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
