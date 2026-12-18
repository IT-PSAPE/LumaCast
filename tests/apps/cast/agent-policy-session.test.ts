import { createDefaultAgentConfig, matrixForTier } from '@lumacast/protocol';
import { describe, expect, it } from 'vitest';
import {
  decideAction, decideToolAction, hashMcpToken, principalKey, resolvePrincipalPermissions, SessionGrants,
} from '../../../apps/cast/main/agent/permission-policy';

describe('agent session permission policy', () => {
  it('keeps grants isolated, accumulates risks, and supports selective and full revocation', () => {
    const config = createDefaultAgentConfig();
    config.inApp = { matrix: matrixForTier('ask-everything'), showSafetyInterlock: false };
    const app = { kind: 'in-app', threadId: 'thread' } as const;
    const client = { kind: 'mcp', clientId: 'client', clientName: 'Client' } as const;
    const grants = new SessionGrants();
    expect(principalKey(app)).toBe('in-app');
    expect(principalKey(client)).toBe('mcp:client');
    expect(resolvePrincipalPermissions(config, app)).toBe(config.inApp);
    expect(resolvePrincipalPermissions(config, client)).toBeNull();
    grants.grant('in-app', 'read');
    grants.grant('in-app', 'write');
    grants.grant('mcp:client', 'read');
    expect(decideAction(config.inApp, grants, 'in-app', 'read')).toEqual({ decision: 'auto', interlockEnabled: false });
    expect(decideAction(config.inApp, grants, 'in-app', 'write').decision).toBe('auto');
    expect(decideAction(config.inApp, grants, 'mcp:other', 'write').decision).toBe('ask');
    config.inApp.matrix.read = 'deny';
    expect(decideAction(config.inApp, grants, 'in-app', 'read').decision).toBe('deny');
    grants.clear('in-app');
    expect(grants.has('in-app', 'write')).toBe(false);
    expect(grants.has('mcp:client', 'read')).toBe(true);
    grants.clear();
    expect(grants.has('mcp:client', 'read')).toBe(false);
  });

  it('requires both write and broadcast permission for playback automation edits', () => {
    const permissions = createDefaultAgentConfig().inApp;
    const grants = new SessionGrants();
    permissions.matrix.broadcast = 'auto';
    permissions.matrix.write = 'ask';
    expect(decideToolAction(permissions, grants, 'in-app', 'cue.update')).toMatchObject({ decision: 'ask', grantableRisk: null });
    grants.grant('in-app', 'write');
    expect(decideToolAction(permissions, grants, 'in-app', 'cue.update').decision).toBe('auto');
    permissions.matrix.broadcast = 'deny';
    expect(decideToolAction(permissions, grants, 'in-app', 'cue.update').decision).toBe('deny');
    expect(decideToolAction(permissions, grants, 'in-app', 'playlist.list')).toMatchObject({ grantableRisk: 'read' });
  });

  it('hashes bearer tokens consistently without storing the token', () => {
    expect(hashMcpToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hashMcpToken('different')).not.toBe(hashMcpToken('abc'));
  });
});
