import { useCallback, useEffect, useState } from 'react';
import type { ActionRiskClass } from '@lumacast/commands';
import { ACTION_RISK_CLASSES } from '@lumacast/commands';
import { AGENT_PERMISSION_TIERS, matrixForTier, tierForMatrix } from '@lumacast/protocol';
import type {
  AgentConfig,
  AgentCredentialStatus,
  AgentMcpClient,
  AgentMcpStatus,
  AgentPermissionDecision,
  AgentPermissionMatrix,
  AgentPermissionTier,
  AgentPrincipalPermissions,
} from '@lumacast/protocol';
import { Button, SegmentedControl, Label, Select, Checkbox, TextField, Textarea, useConfirm, Field } from '@lumacast/ui';
import { AgentConnections, waitForAgentConnectionWrites } from './agent-connections';
import { Section } from '@renderer/components/layout/inspector-section';
import { castApi } from '@renderer/runtime/cast-gateway';

const RISK_CLASS_LABELS: Record<ActionRiskClass, string> = {
  read: 'Read',
  write: 'Write',
  destructive: 'Destructive',
  broadcast: 'Broadcast',
  filesystem: 'Filesystem',
};

const CUSTOM_TIER = 'custom';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function truncateMiddle(value: string, max = 64): string {
  if (value.length <= max) return value;
  const keep = Math.floor((max - 1) / 2);
  return `${value.slice(0, keep)}…${value.slice(value.length - keep)}`;
}

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString();
}

interface SettingWrites<T> {
  confirmed: T;
  version: number;
  settledVersion: number;
  pending: Promise<void>;
}

function settingWrites<T>(confirmed: T): SettingWrites<T> {
  return { confirmed, version: 0, settledVersion: 0, pending: Promise.resolve() };
}

// Writes run in order so a later failure can restore the last value actually
// accepted by the server, even when several edits were submitted together.
function enqueueSettingWrite<T>(
  writes: SettingWrites<T>,
  save: () => Promise<T>,
  onSuccess: (value: T) => void,
  onFailure: (value: T, error: unknown) => void,
): void {
  const version = ++writes.version;
  writes.pending = writes.pending.then(async () => {
    try {
      writes.confirmed = await save();
      writes.settledVersion = version;
      if (version === writes.version) onSuccess(writes.confirmed);
    } catch (error) {
      writes.settledVersion = version;
      if (version === writes.version) onFailure(writes.confirmed, error);
    }
  });
}

// Settings can close and reopen while writes are still in flight. Keep the
// queues across panel instances so a later panel cannot overtake older edits.
const instructionWrites = settingWrites('');
const permissionWrites = settingWrites<AgentPrincipalPermissions | null>(null);
const mcpWrites = settingWrites<AgentMcpStatus | null>(null);

export function AgentSettingsPanel() {
  const confirm = useConfirm();

  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [credentialStatuses, setCredentialStatuses] = useState<AgentCredentialStatus[]>([]);
  const [mcpStatus, setMcpStatus] = useState<AgentMcpStatus | null>(null);

  const [instructionsDraft, setInstructionsDraft] = useState('');
  const [instructionsError, setInstructionsError] = useState<string | null>(null);

  const [permissionsError, setPermissionsError] = useState<string | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);

  const [mcpError, setMcpError] = useState<string | null>(null);
  const [addingClient, setAddingClient] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientTier, setNewClientTier] = useState<AgentPermissionTier>('unrestricted');
  const [creatingClient, setCreatingClient] = useState(false);
  const [revealedClient, setRevealedClient] = useState<{ token: string; configSnippet: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        await Promise.all([instructionWrites.pending, permissionWrites.pending, mcpWrites.pending, waitForAgentConnectionWrites()]);
        if (cancelled) return;
        const [nextConfig, statuses, status] = await Promise.all([
          castApi.agentGetConfig(),
          castApi.agentGetCredentialStatus(),
          castApi.agentGetMcpStatus(),
        ]);
        if (cancelled) return;
        instructionWrites.confirmed = nextConfig.instructions;
        permissionWrites.confirmed = nextConfig.inApp;
        mcpWrites.confirmed = status;
        setConfig(nextConfig);
        setInstructionsDraft(nextConfig.instructions);
        setCredentialStatuses(statuses);
        setMcpStatus(status);
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      }
    }
    void load();
    return () => { cancelled = true; };
  }, []);

  const acceptMcpStatus = useCallback((status: AgentMcpStatus) => {
    const writes = mcpWrites;
    writes.confirmed = status;
    setMcpStatus((current) => writes.settledVersion < writes.version && current
      ? { ...status, enabled: current.enabled }
      : status);
  }, []);
  useEffect(() => castApi.onAgentMcpStatus(acceptMcpStatus), [acceptMcpStatus]);

  // Connection writes return a full config snapshot. Keep edits owned by
  // other settings controls when applying that snapshot.
  const acceptConnectionConfig = useCallback((next: AgentConfig) => {
    setConfig((current) => current ? {
      ...current,
      provider: next.provider,
      model: next.model,
      baseUrl: next.baseUrl,
      providerBaseUrls: next.providerBaseUrls,
      composerModels: next.composerModels,
    } : next);
  }, []);

  if (!config) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-body-sm text-tertiary">Loading…</p>
        {loadError ? <p role="alert" className="text-body-sm text-error">{loadError}</p> : null}
      </div>
    );
  }

  const currentTier = tierForMatrix(config.inApp.matrix);
  const tierValue = currentTier ?? CUSTOM_TIER;
  const clients = mcpStatus?.clients ?? [];

  function handleInstructionsBlur() {
    if (!config || instructionsDraft === config.instructions) return;
    const submitted = instructionsDraft;
    setConfig((current) => current ? { ...current, instructions: submitted } : current);
    setInstructionsError(null);
    enqueueSettingWrite(instructionWrites,
      async () => (await castApi.agentUpdateConfig({ instructions: submitted })).instructions,
      (instructions) => setConfig((current) => current ? { ...current, instructions } : current),
      (instructions, error) => {
        setConfig((current) => current ? { ...current, instructions } : current);
        setInstructionsError(errorMessage(error));
      });
  }

  function commitInApp(matrix: AgentPermissionMatrix, showSafetyInterlock: boolean) {
    if (!config) return;
    const submitted = { matrix, showSafetyInterlock };
    setConfig((current) => current ? { ...current, inApp: submitted } : current);
    setPermissionsError(null);
    enqueueSettingWrite(permissionWrites,
      async () => (await castApi.agentUpdateConfig({ inApp: submitted })).inApp,
      (inApp) => { if (inApp) setConfig((current) => current ? { ...current, inApp } : current); },
      (inApp, error) => {
        if (inApp) setConfig((current) => current ? { ...current, inApp } : current);
        setPermissionsError(errorMessage(error));
      });
  }

  function handleTierChange(value: string) {
    if (!config || value === CUSTOM_TIER) return;
    commitInApp(matrixForTier(value as AgentPermissionTier), config.inApp.showSafetyInterlock);
  }

  function handleMatrixRowChange(riskClass: ActionRiskClass, value: string | string[]) {
    if (!config || Array.isArray(value)) return;
    const nextMatrix = { ...config.inApp.matrix, [riskClass]: value as AgentPermissionDecision };
    commitInApp(nextMatrix, config.inApp.showSafetyInterlock);
  }

  function handleInterlockChange(checked: boolean) {
    if (!config) return;
    commitInApp(config.inApp.matrix, checked);
  }

  function handleInterlockValueChange(value: string | string[]) {
    // Base UI's ToggleGroup emits '' when the active segment is clicked
    // again (deselecting it); this control always has one of the two
    // segments active, so that case is a no-op.
    if (Array.isArray(value) || value === '') return;
    handleInterlockChange(value === 'yes');
  }

  async function handleAddFolder() {
    setFilesError(null);
    try {
      const next = await castApi.agentGrantFilesystemRoot();
      if (next) setConfig((current) => current ? { ...current, filesystem: next.filesystem } : next);
    } catch (error) {
      setFilesError(errorMessage(error));
    }
  }

  async function handleRemoveFolder(path: string) {
    setFilesError(null);
    try {
      await castApi.agentRevokeFilesystemRoot({ path });
      setConfig((prev) => prev ? { ...prev, filesystem: { allowedRoots: prev.filesystem.allowedRoots.filter((root) => root !== path) } } : prev);
    } catch (error) {
      setFilesError(errorMessage(error));
    }
  }

  async function refreshMcpStatus() {
    try {
      const status = await castApi.agentGetMcpStatus();
      acceptMcpStatus(status);
    } catch (error) {
      setMcpError(errorMessage(error));
    }
  }

  function handleMcpEnabledChange(checked: boolean) {
    if (!mcpStatus) return;
    setMcpStatus((current) => current ? { ...current, enabled: checked } : current);
    setMcpError(null);
    enqueueSettingWrite(mcpWrites, () => castApi.agentSetMcpEnabled({ enabled: checked }),
      (status) => { if (status) acceptMcpStatus(status); },
      (status, error) => {
        setMcpStatus(status);
        setMcpError(errorMessage(error));
      });
  }

  function handleClientTierChange(client: AgentMcpClient, value: string) {
    if (value === CUSTOM_TIER) return;
    const permissions = { matrix: matrixForTier(value as AgentPermissionTier), showSafetyInterlock: client.permissions.showSafetyInterlock };
    setMcpError(null);
    castApi.agentUpdateMcpClientPermissions({ clientId: client.id, permissions })
      .then(acceptMcpStatus)
      .catch((error) => setMcpError(errorMessage(error)));
  }

  async function handleRevokeClient(client: AgentMcpClient) {
    const confirmed = await confirm({
      title: `Revoke ${client.name}?`,
      description: 'This client loses access immediately and must be reconnected with a new token.',
      confirmLabel: 'Revoke',
      tone: 'danger',
    });
    if (!confirmed) return;
    setMcpError(null);
    try {
      const status = await castApi.agentRevokeMcpClient({ clientId: client.id });
      acceptMcpStatus(status);
    } catch (error) {
      setMcpError(errorMessage(error));
    }
  }

  async function handleCreateClient() {
    const name = newClientName.trim();
    if (!name) return;
    setMcpError(null);
    setCreatingClient(true);
    try {
      const result = await castApi.agentCreateMcpClient({ name, tier: newClientTier });
      setRevealedClient({ token: result.token, configSnippet: result.configSnippet });
      setAddingClient(false);
      setNewClientName('');
      await refreshMcpStatus();
    } catch (error) {
      setMcpError(errorMessage(error));
    } finally {
      setCreatingClient(false);
    }
  }

  function handleCopyToken() {
    if (revealedClient) void castApi.writeClipboardText(revealedClient.token);
  }

  function handleCopyConfig() {
    if (revealedClient) void castApi.writeClipboardText(revealedClient.configSnippet);
  }

  function handleCopyMcpSetup() {
    if (!config) return;
    const endpoint = mcpStatus?.endpoint ?? `http://127.0.0.1:${config.mcp.port ?? 'PORT'}/mcp`;
    const token = revealedClient?.token ?? '<token>';
    void castApi.writeClipboardText(buildMcpSetupInstructions({ endpoint, token }));
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <AgentConnections config={config} onConfig={acceptConnectionConfig} statuses={credentialStatuses} onStatuses={setCredentialStatuses} />

      <Section.Root>
        <Section.Header><Label.sm>Custom instructions</Label.sm></Section.Header>
        <Section.Body>
          <Textarea
            aria-label="Custom instructions"
            value={instructionsDraft}
            onValueChange={setInstructionsDraft}
            onBlur={handleInstructionsBlur}
            placeholder="e.g. Keep playlist names in Title Case."
            rows={6}
          />
          {instructionsError ? <p role="alert" className="text-body-sm text-error">{instructionsError}</p> : null}
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header><Label.sm>Permissions</Label.sm></Section.Header>
        <Section.Body>
          <Field>
            <Field.Label>Permission tier</Field.Label>
            <Select
              value={tierValue}
              onValueChange={handleTierChange}
            >
              {[...AGENT_PERMISSION_TIERS.map((tier) => ({ value: tier.id, label: tier.label })), ...(currentTier === null ? [{ value: CUSTOM_TIER, label: 'Custom' }] : [])].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>

          <div className="flex flex-col gap-2">
            {ACTION_RISK_CLASSES.map((riskClass) => (
              <div key={riskClass} className="flex items-center justify-between gap-3">
                <span className="text-body-sm text-secondary">{RISK_CLASS_LABELS[riskClass]}</span>
                <SegmentedControl
                  value={config.inApp.matrix[riskClass]}
                  onValueChange={(value) => handleMatrixRowChange(riskClass, value)}
                  aria-label={`${RISK_CLASS_LABELS[riskClass]} permission`}
                  fill
                  className="w-44"
                >
                  <SegmentedControl.Label value={'auto' satisfies AgentPermissionDecision} fill>Auto</SegmentedControl.Label>
                  <SegmentedControl.Label value={'ask' satisfies AgentPermissionDecision} fill>Ask</SegmentedControl.Label>
                  <SegmentedControl.Label value={'deny' satisfies AgentPermissionDecision} fill>Deny</SegmentedControl.Label>
                </SegmentedControl>
              </div>
            ))}

            <div className="flex items-center justify-between gap-3">
              <span className="text-body-sm text-secondary">Ask before broadcast while an output is live</span>
              <SegmentedControl
                value={config.inApp.showSafetyInterlock ? 'yes' : 'no'}
                onValueChange={handleInterlockValueChange}
                aria-label="Ask before broadcast while an output is live"
                fill
                className="w-44"
              >
                <SegmentedControl.Label value="yes" fill>Yes</SegmentedControl.Label>
                <SegmentedControl.Label value="no" fill>No</SegmentedControl.Label>
              </SegmentedControl>
            </div>
          </div>

          {permissionsError ? <p role="alert" className="text-body-sm text-error">{permissionsError}</p> : null}
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header><Label.sm>Folders the assistant can read</Label.sm></Section.Header>
        <Section.Body>
          {config.filesystem.allowedRoots.length === 0 ? (
            <p className="text-body-sm text-tertiary">No folders granted.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {config.filesystem.allowedRoots.map((path) => (
                <li key={path} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-mono text-body-sm text-secondary" title={path}>{truncateMiddle(path)}</span>
                  <Button variant="danger" onClick={() => void handleRemoveFolder(path)}>Remove</Button>
                </li>
              ))}
            </ul>
          )}
          <Button onClick={() => void handleAddFolder()}>Add folder…</Button>
          {filesError ? <p role="alert" className="text-body-sm text-error">{filesError}</p> : null}
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <div className="flex w-full items-center justify-between">
            <Label.sm>MCP server</Label.sm>
            <Button variant="ghost" onClick={handleCopyMcpSetup}>Copy setup</Button>
          </div>
        </Section.Header>
        <Section.Body>
          <Checkbox checked={mcpStatus?.enabled ?? false} onCheckedChange={handleMcpEnabledChange} label="Enable MCP server" />

          <p className="text-body-sm text-secondary">{mcpStatus?.running ? `Running on ${mcpStatus.endpoint}` : 'Stopped'}</p>
          {mcpStatus?.lastError ? <p role="alert" className="text-body-sm text-error">{mcpStatus.lastError}</p> : null}

          {clients.length > 0 ? (
            <table className="w-full text-body-sm">
              <thead>
                <tr className="text-left text-tertiary">
                  <th className="py-1 font-normal">Name</th>
                  <th className="py-1 font-normal">Tier</th>
                  <th className="py-1 font-normal">Created</th>
                  <th className="py-1 font-normal">Last seen</th>
                  <th className="py-1 font-normal" />
                </tr>
              </thead>
              <tbody>
                {clients.map((client) => {
                  const clientTier = tierForMatrix(client.permissions.matrix);
                  return (
                    <tr key={client.id} className="border-t border-secondary" data-testid={`mcp-client-${client.id}`}>
                      <td className="py-1.5 text-primary">{client.name}</td>
                      <td className="py-1.5">
                        <Field labelPlacement="hidden">
                          <Field.Label>{`${client.name} permission tier`}</Field.Label>
                          <Select
                            value={clientTier ?? CUSTOM_TIER}
                            onValueChange={(value) => handleClientTierChange(client, value)}
                            className="w-full"
                          >
                            {[...AGENT_PERMISSION_TIERS.map((tier) => ({ value: tier.id, label: tier.label })), ...(clientTier === null ? [{ value: CUSTOM_TIER, label: 'Custom' }] : [])].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                          </Select>
                        </Field>
                      </td>
                      <td className="py-1.5 text-secondary">{formatTimestamp(client.createdAt)}</td>
                      <td className="py-1.5 text-secondary">{client.lastSeenAt ? formatTimestamp(client.lastSeenAt) : 'Never'}</td>
                      <td className="py-1.5 text-right">
                        <Button variant="danger" onClick={() => void handleRevokeClient(client)}>Revoke</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}

          {revealedClient ? (
            <div className="flex flex-col gap-2 rounded-control border border-primary p-3">
              <Field>
                <Field.Label>Token</Field.Label>
                <TextField value={revealedClient.token} onValueChange={() => undefined} disabled />
              </Field>
              <p className="text-body-sm text-tertiary">This token won&apos;t be shown again.</p>
              <div className="flex items-center gap-2">
                <Button onClick={handleCopyToken}>Copy token</Button>
                <Button onClick={handleCopyConfig}>Copy config</Button>
                <Button variant="ghost" onClick={() => setRevealedClient(null)}>Done</Button>
              </div>
            </div>
          ) : addingClient ? (
            <div className="flex items-center gap-2">
              <Field labelPlacement="hidden">
                <Field.Label>Client name</Field.Label>
                <TextField
                  value={newClientName}
                  onValueChange={setNewClientName}
                  placeholder="Client name"
                  className="flex-1"
                />
              </Field>
              <Field labelPlacement="hidden">
                <Field.Label>Permission tier</Field.Label>
                <Select
                  value={newClientTier}
                  onValueChange={(value) => setNewClientTier(value as AgentPermissionTier)}
                  className="w-full"
                >
                  {[...AGENT_PERMISSION_TIERS.map((tier) => ({ value: tier.id, label: tier.label }))].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                </Select>
              </Field>
              <Button onClick={() => void handleCreateClient()} disabled={!newClientName.trim() || creatingClient}>
                {creatingClient ? 'Creating…' : 'Create'}
              </Button>
              <Button variant="ghost" onClick={() => { setAddingClient(false); setNewClientName(''); }}>Cancel</Button>
            </div>
          ) : (
            <Button onClick={() => setAddingClient(true)}>Add client</Button>
          )}

          {mcpError ? <p role="alert" className="text-body-sm text-error">{mcpError}</p> : null}
        </Section.Body>
      </Section.Root>
    </div>
  );
}

/** The plain-text setup instructions "Copy setup" places on the clipboard. Exported for its own unit test. */
export function buildMcpSetupInstructions({ endpoint, token }: { endpoint: string; token: string }): string {
  return `LumaCast MCP server

Endpoint: ${endpoint}  (MCP Streamable HTTP; loopback only — the client must run on this Mac, and LumaCast must be open)
Auth: Authorization: Bearer ${token}
Create a client under Settings → Assistant → MCP server; its token is shown once. New clients are unrestricted by default; change the tier per client.

Claude Code:
claude mcp add --transport http lumacast ${endpoint} --header "Authorization: Bearer ${token}"

Claude Desktop / Cursor / any stdio-only client (mcpServers entry):
{
  "lumacast": {
    "command": "npx",
    "args": ["-y", "mcp-remote", "${endpoint}", "--header", "Authorization:\${AUTH_HEADER}"],
    "env": { "AUTH_HEADER": "Bearer ${token}" }
  }
}

Clients with native HTTP MCP support: URL ${endpoint}, header Authorization: Bearer ${token}.`;
}
