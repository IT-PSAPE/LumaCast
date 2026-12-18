import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ACTION_METADATA } from '@lumacast/commands';
import { createDefaultAgentConfig, matrixForTier } from '@lumacast/protocol';
import { describe, expect, it } from 'vitest';
import { PathAuthorizer } from '../../../apps/cast/main/agent/path-authorization';
import {
  decideAction, principalKey, resolvePrincipalPermissions, SessionGrants,
} from '../../../apps/cast/main/agent/permission-policy';

describe('Cast agent permissions', () => {
  it('keeps a denied broadcast action blocked even with a session grant', () => {
    const permissions = { matrix: matrixForTier('read-only'), showSafetyInterlock: true };
    const grants = new SessionGrants();
    const risk = ACTION_METADATA['slide.take'].risk;
    grants.grant('mcp:client', risk);
    expect(decideAction(permissions, grants, 'mcp:client', risk)).toEqual({
      decision: 'deny', interlockEnabled: true,
    });
  });

  it('limits session grants to the principal and refuses revoked MCP clients', () => {
    const config = createDefaultAgentConfig();
    const permissions = { matrix: matrixForTier('ask-everything'), showSafetyInterlock: true };
    config.mcp.clients.push({ id: 'client', name: 'Client', tokenHash: 'hash',
      createdAt: '2026-01-01', lastSeenAt: null, permissions });
    const principal = { kind: 'mcp', clientId: 'client', clientName: 'Client' } as const;
    const grants = new SessionGrants();
    const risk = ACTION_METADATA['slide.take'].risk;
    const resolved = resolvePrincipalPermissions(config, principal)!;
    grants.grant(principalKey(principal), risk);
    expect(decideAction(resolved, grants, principalKey(principal), risk).decision).toBe('auto');
    expect(decideAction(resolved, grants, 'mcp:other', risk).decision).toBe('ask');
    expect(decideAction(resolved, grants, 'in-app', risk).decision).toBe('ask');
    config.mcp.clients = [];
    expect(resolvePrincipalPermissions(config, principal)).toBeNull();
  });

  it('allows files in scope and rejects sibling paths, symlink escapes and credentials', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-permissions-'));
    try {
      const allowed = path.join(directory, 'docs');
      const sibling = path.join(directory, 'documents');
      await mkdir(allowed);
      await mkdir(sibling);
      const inside = path.join(allowed, 'notes.txt');
      const outside = path.join(sibling, 'private.txt');
      const credential = path.join(allowed, '.env');
      const link = path.join(allowed, 'linked');
      await Promise.all([writeFile(inside, 'notes'), writeFile(outside, 'private'), writeFile(credential, 'secret')]);
      await symlink(sibling, link, process.platform === 'win32' ? 'junction' : 'dir');
      const authorizer = new PathAuthorizer(() => [allowed]);
      const options = { purpose: 'document' } as const;
      await expect(authorizer.authorizeRead(inside, options)).resolves.toMatchObject({ path: await realpath(inside), size: 5 });
      for (const file of [outside, path.join(link, 'private.txt')]) {
        await expect(authorizer.authorizeRead(file, options)).rejects.toMatchObject({ code: 'outside-allowed-roots' });
      }
      await expect(authorizer.authorizeRead(credential, options)).rejects.toMatchObject({ code: 'system-path' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
