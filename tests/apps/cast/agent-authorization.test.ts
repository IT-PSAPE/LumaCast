import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAgentConfig, decodeAgentConfigUpdate } from '@lumacast/agent-model';
import { agentRules, CodecError } from '@lumacast/protocol';
import { AgentConfigStore } from '../../../packages/agent-host/src/agent-config-store';
import { AgentRuntime } from '../../../packages/agent-host/src/agent-runtime';
import { createAgentHandlers } from '../../../apps/cast/main/ipc/agent';

const state = vi.hoisted(() => ({ directory: '' }));
vi.mock('electron', () => ({ app: { getPath: () => state.directory }, safeStorage: {}, utilityProcess: {}, clipboard: {} }));

afterEach(() => {
  vi.restoreAllMocks();
  if (state.directory) rmSync(state.directory, { recursive: true, force: true });
  state.directory = '';
});

describe('agent settings boundary', () => {
  it('keeps first-run defaults but fails closed on a damaged permissions file', () => {
    state.directory = mkdtempSync(path.join(tmpdir(), 'cast-agent-test-'));
    const store = new AgentConfigStore(state.directory, agentRules);
    const configPath = path.join(state.directory, 'agent-config.json');
    expect(store.load().permissions).toEqual(createDefaultAgentConfig().permissions);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const contents of ['{', '{"version":1}']) {
      writeFileSync(configPath, contents);
      expect(store.load().permissions).toEqual(agentRules.blocked());
      expect(readFileSync(configPath + '.bak', 'utf8')).toBe(contents);
    }
  });

  it('leaves permissions, folder grants and MCP credentials to their dedicated handlers', () => {
    const context = { boundary: 'rpc', operation: 'agentUpdateConfig', path: '' };
    for (const patch of [{ permissions: { chat: {}, apps: {} } }, { filesystem: { allowedRoots: ['/'] } }, { mcp: { enabled: true } }, { providerApps: ['openai'] }]) {
      expect(() => decodeAgentConfigUpdate(patch, context)).toThrow(CodecError);
    }
    expect(decodeAgentConfigUpdate({ instructions: 'Test' }, context)).toEqual({ instructions: 'Test' });
  });

  it('saves changed rules without interrupting a reply', async () => {
    state.directory = mkdtempSync(path.join(tmpdir(), 'cast-agent-test-'));
    const stop = vi.spyOn(AgentRuntime.prototype, 'stopAll');
    const { handlers } = createAgentHandlers({ getMainWindow: () => null } as never);
    await handlers.agentUpdateConfig({} as never, { instructions: 'Keep it short' });
    await handlers.agentSetPermissions({} as never, { ruleSet: 'chat', rules: { 'slide.take': 'deny' } });
    expect(stop).not.toHaveBeenCalled();
    expect(await handlers.agentGetConfig({} as never)).toMatchObject({ instructions: 'Keep it short', permissions: { chat: { 'slide.take': 'deny' }, apps: {} } });
  });
});
