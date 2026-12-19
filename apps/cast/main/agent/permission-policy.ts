import crypto from 'node:crypto';
import type {
  AgentConfig,
  AgentPermissionDecision,
  AgentPrincipal,
  AgentPrincipalPermissions,
} from '@lumacast/protocol';
import { ACTION_METADATA, isPlaybackAutomationEdit, type ActionId, type ActionRiskClass } from '@lumacast/commands';

/**
 * Resolves *whether* an agent principal may run an action, ahead of the
 * renderer being asked to run it.
 *
 * The split with `use-agent-action-dispatcher.ts` is deliberate:
 * main decides `auto`/`ask`/`deny` from the stored matrix plus this session's
 * grants and never sends a `deny` across the boundary at all; the renderer
 * owns the prompt, the show-safety interlock, and execution.
 */

/**
 * Identifies one principal for grant bookkeeping: `'in-app'` for the
 * assistant panel, `'mcp:<clientId>'` for an external client. Deliberately
 * *not* per-thread — a user who answers "always allow" in one chat does not
 * expect to be asked again in the next one, and the config's `inApp`
 * permissions are themselves a single, app-wide setting.
 */
export type PrincipalKey = string;

export function principalKey(principal: AgentPrincipal): PrincipalKey {
  return principal.kind === 'in-app' ? 'in-app' : `mcp:${principal.clientId}`;
}

/**
 * "Always allow" answers, held in memory for the life of the process.
 *
 * Not persisted on purpose: a standing grant that survives a restart is a
 * permission change, and permission changes belong in the settings UI where
 * the user can see and revoke them — not in a prompt answered mid-task. A
 * relaunch is therefore the guaranteed way back to the configured matrix.
 */
export class SessionGrants {
  private readonly granted = new Map<PrincipalKey, Set<ActionRiskClass>>();

  grant(key: PrincipalKey, risk: ActionRiskClass): void {
    const existing = this.granted.get(key);
    if (existing) {
      existing.add(risk);
      return;
    }
    this.granted.set(key, new Set([risk]));
  }

  has(key: PrincipalKey, risk: ActionRiskClass): boolean {
    return this.granted.get(key)?.has(risk) ?? false;
  }

  /** Clears one principal's grants, or every principal's when `key` is omitted. */
  clear(key?: PrincipalKey): void {
    if (key === undefined) {
      this.granted.clear();
      return;
    }
    this.granted.delete(key);
  }
}

/**
 * The permission settings that apply to one principal. `null` means the
 * principal is unknown — an MCP client id that is not (or is no longer) in
 * the config — and the caller must refuse rather than fall back to any
 * default.
 */
export function resolvePrincipalPermissions(
  config: AgentConfig,
  principal: AgentPrincipal,
): AgentPrincipalPermissions | null {
  if (principal.kind === 'in-app') return config.inApp;
  const client = config.mcp.clients.find((candidate) => candidate.id === principal.clientId);
  return client ? client.permissions : null;
}

export interface ActionDecision {
  decision: AgentPermissionDecision;
  /** Passed to the renderer so the show-safety interlock can apply even to an `auto` action. */
  interlockEnabled: boolean;
}

/**
 * Combines the stored matrix with this session's grants:
 *
 * - `deny` in the matrix is absolute — a session grant can never override it,
 *   because the only way to record one is to have been asked, and a denied
 *   class is never asked about.
 * - `auto` in the matrix, or any session grant for the class, runs silently.
 * - anything else prompts.
 */
export function decideAction(
  permissions: AgentPrincipalPermissions,
  grants: SessionGrants,
  key: PrincipalKey,
  risk: ActionRiskClass,
): ActionDecision {
  const interlockEnabled = permissions.showSafetyInterlock;
  const configured = permissions.matrix[risk];
  if (configured === 'deny') return { decision: 'deny', interlockEnabled };
  if (configured === 'auto' || grants.has(key, risk)) return { decision: 'auto', interlockEnabled };
  return { decision: 'ask', interlockEnabled };
}

export function decideToolAction(
  permissions: AgentPrincipalPermissions,
  grants: SessionGrants,
  key: PrincipalKey,
  actionId: ActionId,
) {
  const risk = ACTION_METADATA[actionId].risk;
  const primary = decideAction(permissions, grants, key, risk);
  if (!isPlaybackAutomationEdit(actionId)) return { ...primary, grantableRisk: risk };
  const write = decideAction(permissions, grants, key, 'write');
  const decision = primary.decision === 'deny' || write.decision === 'deny' ? 'deny'
    : primary.decision === 'ask' || write.decision === 'ask' ? 'ask' : 'auto';
  // A single answer cannot grant two independent classes of access.
  return { ...primary, decision, grantableRisk: null } as const;
}

// ---------------------------------------------------------------------------
// MCP bearer tokens
// ---------------------------------------------------------------------------

/** SHA-256, lowercase hex — the exact form stored in `AgentMcpClient.tokenHash`. */
export function hashMcpToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}
