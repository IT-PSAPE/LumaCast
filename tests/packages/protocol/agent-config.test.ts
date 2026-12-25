import { createDefaultAgentConfig, DEFAULT_MCP_PORT } from '@lumacast/agent-model';
import { agentRules, CodecError } from '@lumacast/protocol';
import { describe, expect, it } from 'vitest';

const context = { boundary: 'agent-config', operation: 'load', path: '' };
const decode = (value: unknown) => agentRules.decodeConfig(value, context);

const matrix = (decision: string, overrides: Record<string, string> = {}) => ({
  read: decision, write: decision, destructive: decision, broadcast: decision, filesystem: decision, ...overrides,
});

function versionOne(risks: Record<string, string>, showSafetyInterlock = true) {
  return {
    version: 1, provider: 'anthropic', model: 'claude', baseUrl: null, instructions: 'We use the NIV.',
    inApp: { matrix: risks, showSafetyInterlock },
    mcp: {
      enabled: true, port: 5000,
      clients: [{ id: 'c', name: 'Codex', tokenHash: 'h', createdAt: 'x', lastSeenAt: null, permissions: {} }],
    },
    filesystem: { allowedRoots: ['/shows'] },
  };
}

describe('agent config', () => {
  it('round-trips the current version', () => {
    const config = createDefaultAgentConfig();
    config.permissions.apps['slide.take'] = 'deny';
    config.providerApps = ['openai'];
    config.mcp.apps = [{ name: 'Codex', lastUsedAt: '2026-01-01T00:00:00.000Z' }];
    expect(decode(JSON.parse(JSON.stringify(config)))).toEqual(config);
  });

  it('rejects unknown versions and decisions, and drops rules for actions that no longer exist', () => {
    const config = createDefaultAgentConfig();
    expect(() => decode({ ...config, version: 3 })).toThrow(CodecError);
    expect(() => decode({ ...config, permissions: { chat: { 'slide.take': 'maybe' }, apps: {} } })).toThrow(CodecError);
    expect(decode({ ...config, permissions: { chat: { 'gone.action': 'auto', 'slide.take': 'auto' }, apps: {} } }).permissions.chat)
      .toEqual({ 'slide.take': 'auto' });
  });
});

describe('version 1 config', () => {
  it('keeps settings and moves an untouched file to the new defaults', () => {
    const config = decode(versionOne(matrix('auto')));
    expect(config).toMatchObject({
      version: 2, provider: 'anthropic', model: 'claude', instructions: 'We use the NIV.',
      permissions: { chat: {}, apps: {} }, filesystem: { allowedRoots: ['/shows'] },
    });
    expect(agentRules.permissionFor(config.permissions, 'chat', 'slide.take')).toBe('ask');
  });

  it('carries changed permissions over action by action', () => {
    const config = decode(versionOne(matrix('ask', { read: 'auto', destructive: 'deny' })));
    expect(agentRules.permissionFor(config.permissions, 'chat', 'element.update')).toBe('ask');
    expect(agentRules.permissionFor(config.permissions, 'chat', 'playlist.delete')).toBe('deny');
    expect(agentRules.permissionFor(config.permissions, 'chat', 'playlist.list')).toBe('auto');
  });

  it('keeps asking before going live when the old live-output prompt was on', () => {
    const live = matrix('auto', { filesystem: 'deny' });
    expect(agentRules.permissionFor(decode(versionOne(live)).permissions, 'chat', 'slide.take')).toBe('ask');
    expect(agentRules.permissionFor(decode(versionOne(live, false)).permissions, 'chat', 'slide.take')).toBe('auto');
  });

  it('keeps the server setting but not the old per-app tokens', () => {
    expect(decode(versionOne(matrix('auto'))).mcp).toEqual({ enabled: true, port: 5000, keyHash: null, apps: [] });
    const { port: _port, ...mcp } = versionOne(matrix('auto')).mcp;
    expect(decode({ ...versionOne(matrix('auto')), mcp }).mcp.port).toBe(DEFAULT_MCP_PORT);
  });

  it('refuses a file with missing permissions instead of guessing', () => {
    expect(() => decode({ ...versionOne(matrix('auto')), inApp: undefined })).toThrow(CodecError);
    expect(() => decode({ version: 1 })).toThrow(CodecError);
  });
});
