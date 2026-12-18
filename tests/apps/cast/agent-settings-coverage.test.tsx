// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultAgentConfig, matrixForTier, type AgentConfig, type AgentMcpClient, type AgentMcpStatus,
  type AgentSettingsUpdate, type AgentModelInfo,
} from '@lumacast/protocol';
import { AgentSettingsPanel, buildMcpSetupInstructions } from '@renderer/screens/settings/agent-settings-panel';

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(), getCredentials: vi.fn(), getMcp: vi.fn(), subscribe: vi.fn(), update: vi.fn(),
  grant: vi.fn(), revokeFolder: vi.fn(), enableMcp: vi.fn(), createClient: vi.fn(), revokeClient: vi.fn(), updateClient: vi.fn(),
  clipboard: vi.fn(), confirm: vi.fn(), setCredential: vi.fn(), deleteCredential: vi.fn(), listModels: vi.fn(), validate: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    agentGetConfig: mocks.getConfig, agentGetCredentialStatus: mocks.getCredentials, agentGetMcpStatus: mocks.getMcp,
    onAgentMcpStatus: mocks.subscribe, agentUpdateConfig: mocks.update, agentGrantFilesystemRoot: mocks.grant,
    agentRevokeFilesystemRoot: mocks.revokeFolder, agentSetMcpEnabled: mocks.enableMcp,
    agentCreateMcpClient: mocks.createClient, agentRevokeMcpClient: mocks.revokeClient,
    agentUpdateMcpClientPermissions: mocks.updateClient, writeClipboardText: mocks.clipboard,
    agentSetCredential: mocks.setCredential, agentDeleteCredential: mocks.deleteCredential,
    agentListModels: mocks.listModels, agentValidateModel: mocks.validate,
  },
}));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));
vi.mock('@renderer/features/agent', () => ({ ModelVendorLogo: () => null }));

let config: AgentConfig;
let mcp: AgentMcpStatus;
const model: AgentModelInfo = { id: 'claude-test', label: 'Claude Test', vendor: 'anthropic', contextWindow: 200000, maxOutputTokens: 4096, supportsTools: true, isFree: false };
const freeModel: AgentModelInfo = { ...model, id: 'free-test', label: 'Free Test', contextWindow: 1000000, isFree: true };
const client: AgentMcpClient = { id: 'client-1', name: 'Studio', createdAt: '2026-01-01T00:00:00Z', lastSeenAt: null,
  permissions: { matrix: matrixForTier('unrestricted'), showSafetyInterlock: true }, tokenHash: 'test-hash' };

beforeEach(() => {
  config = createDefaultAgentConfig();
  mcp = { enabled: false, running: false, port: 43117, endpoint: 'http://127.0.0.1:43117/mcp', clients: [], lastError: null };
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.subscribe.mockReturnValue(mocks.unsubscribe);
  mocks.getConfig.mockImplementation(async () => config);
  mocks.getCredentials.mockResolvedValue([]);
  mocks.getMcp.mockImplementation(async () => mcp);
  mocks.update.mockImplementation(async (patch: AgentSettingsUpdate) => {
    config = { ...config, ...patch, providerBaseUrls: { ...config.providerBaseUrls, ...patch.providerBaseUrls } } as AgentConfig;
    return config;
  });
  mocks.confirm.mockResolvedValue(true);
  mocks.clipboard.mockResolvedValue(undefined);
  mocks.listModels.mockResolvedValue([model, freeModel]);
  mocks.validate.mockResolvedValue('valid');
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function mount() {
  const view = render(<AgentSettingsPanel />);
  await act(async () => {});
  return view;
}
async function choose(label: string, option: string) {
  const trigger = screen.getAllByLabelText(label).at(-1)!;
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const listbox = await screen.findByRole('listbox');
  const item = within(listbox).getByRole('option', { name: option });
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await act(async () => {});
}
function click(name: string, root: Pick<typeof screen, 'getByText'> = screen) {
  const button = root.getByText(name, { exact: true }).closest('button');
  if (!button) throw new Error(`Button not found: ${name}`);
  fireEvent.click(button);
}
const flush = async () => { await act(async () => {}); };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('overlapping assistant settings saves', () => {
  it('waits for saves from a closed panel before loading and accepting edits in a reopened panel', async () => {
    const first = deferred<AgentConfig>();
    const second = deferred<AgentConfig>();
    mocks.update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const original = await mount();
    const input = screen.getByRole('textbox', { name: 'Custom instructions' });
    fireEvent.change(input, { target: { value: 'First' } }); fireEvent.blur(input); await flush();
    fireEvent.change(input, { target: { value: 'Second' } }); fireEvent.blur(input); await flush();
    original.unmount();
    await mount();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(mocks.getConfig).toHaveBeenCalledTimes(1);
    await act(async () => {
      config = { ...config, instructions: 'First' };
      first.resolve(config);
    });
    expect(mocks.update).toHaveBeenCalledTimes(2);
    await act(async () => {
      config = { ...config, instructions: 'Second' };
      second.resolve(config);
    });
    const reopened = screen.getByRole('textbox', { name: 'Custom instructions' });
    expect((reopened as HTMLTextAreaElement).value).toBe('Second');
    fireEvent.change(reopened, { target: { value: 'Third' } }); fireEvent.blur(reopened); await flush();
    expect(mocks.update.mock.calls.map(([patch]) => patch)).toEqual([
      { instructions: 'First' }, { instructions: 'Second' }, { instructions: 'Third' },
    ]);
    expect(config.instructions).toBe('Third');
  }, 20000);

  it('waits for queued connection edits when the panel reopens', async () => {
    config = { ...config, provider: 'anthropic', model: 'claude-test' };
    mocks.getCredentials.mockResolvedValue([{ provider: 'anthropic', hasKey: true, keyHint: null }]);
    const first = deferred<AgentConfig>();
    const second = deferred<AgentConfig>();
    mocks.update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const original = await mount();
    fireEvent.click(screen.getByRole('checkbox', { name: /Free Test/ })); await flush();
    fireEvent.click(screen.getByRole('checkbox', { name: /Claude Test/ })); await flush();
    expect(mocks.update).toHaveBeenCalledTimes(1);
    original.unmount();
    await mount();
    expect(screen.getByText('Loading…')).toBeTruthy();
    await act(async () => {
      config = { ...config, composerModels: { anthropic: ['free-test'] } };
      first.resolve(config);
    });
    expect(mocks.update).toHaveBeenCalledTimes(2);
    await act(async () => {
      config = { ...config, composerModels: { anthropic: ['free-test', 'claude-test'] } };
      second.resolve(config);
    });
    const free = screen.getByRole('checkbox', { name: /Free Test/ });
    expect(free.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(free); await flush();
    expect(config.composerModels.anthropic).toEqual(['claude-test']);
    expect(mocks.update).toHaveBeenCalledTimes(3);
  }, 20000);

  it.each([false, true])('restores confirmed permissions when the first save succeeds is %s', async (firstSucceeds) => {
    const first = deferred<AgentConfig>();
    const second = deferred<AgentConfig>();
    mocks.update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await mount();
    const write = screen.getByRole('group', { name: 'Write permission' });
    const destructive = screen.getByRole('group', { name: 'Destructive permission' });
    click('Ask', within(write)); await flush();
    click('Deny', within(destructive)); await flush();
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(within(destructive).getByRole('button', { name: 'Deny' }).getAttribute('aria-pressed')).toBe('true');
    mocks.grant.mockResolvedValueOnce({ ...config, filesystem: { allowedRoots: ['/shows'] } });
    click('Add folder…'); await flush();
    expect(within(destructive).getByRole('button', { name: 'Deny' }).getAttribute('aria-pressed')).toBe('true');
    const accepted = { ...config, inApp: { ...config.inApp, matrix: { ...config.inApp.matrix, write: 'ask' as const } } };
    await act(async () => { if (firstSucceeds) first.resolve(accepted); else first.reject(new Error('First failed')); });
    expect(mocks.update).toHaveBeenCalledTimes(2);
    await act(async () => { second.reject(new Error('Second failed')); });
    expect(within(write).getByRole('button', { name: firstSucceeds ? 'Ask' : 'Auto' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(destructive).getByRole('button', { name: 'Auto' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe('Second failed');
  }, 20000);

  it.each([false, true])('restores confirmed instructions when the first save succeeds is %s', async (firstSucceeds) => {
    const first = deferred<AgentConfig>();
    const second = deferred<AgentConfig>();
    mocks.update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await mount();
    const input = screen.getByRole('textbox', { name: 'Custom instructions' });
    fireEvent.change(input, { target: { value: 'First' } }); fireEvent.blur(input); await flush();
    fireEvent.change(input, { target: { value: 'Second' } }); fireEvent.blur(input); await flush();
    expect(mocks.update).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (firstSucceeds) first.resolve({ ...config, instructions: 'First' });
      else first.reject(new Error('First failed'));
    });
    expect(mocks.update).toHaveBeenCalledTimes(2);
    await act(async () => { second.reject(new Error('Second failed')); });
    expect(screen.getByRole('alert').textContent).toBe('Second failed');
    expect((input as HTMLTextAreaElement).value).toBe('Second');
    fireEvent.change(input, { target: { value: firstSucceeds ? 'First' : '' } }); fireEvent.blur(input); await flush();
    expect(mocks.update).toHaveBeenCalledTimes(2);
  }, 20000);

  it.each([false, true])('restores confirmed MCP enable state when the first save succeeds is %s', async (firstSucceeds) => {
    const first = deferred<AgentMcpStatus>();
    const second = deferred<AgentMcpStatus>();
    mocks.enableMcp.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await mount();
    const checkbox = screen.getByRole('checkbox', { name: 'Enable MCP server' });
    fireEvent.click(checkbox); await flush();
    fireEvent.click(checkbox); await flush();
    expect(mocks.enableMcp).toHaveBeenCalledTimes(1);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    const accepted = { ...mcp, enabled: true, running: true };
    await act(async () => {
      if (firstSucceeds) {
        const receiveStatus = mocks.subscribe.mock.calls[0][0] as (status: AgentMcpStatus) => void;
        receiveStatus(accepted);
        first.resolve(accepted);
      } else first.reject(new Error('First failed'));
    });
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(mocks.enableMcp).toHaveBeenCalledTimes(2);
    await act(async () => { second.reject(new Error('Second failed')); });
    expect(checkbox.getAttribute('aria-checked')).toBe(String(firstSucceeds));
    expect(screen.getByRole('alert').textContent).toBe('Second failed');
  }, 20000);

  it('continues queued edits after a failure and keeps the successful value', async () => {
    const first = deferred<AgentConfig>();
    const second = deferred<AgentConfig>();
    mocks.update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await mount();
    const input = screen.getByRole('textbox', { name: 'Custom instructions' });
    fireEvent.change(input, { target: { value: 'First' } }); fireEvent.blur(input); await flush();
    fireEvent.change(input, { target: { value: 'Second' } }); fireEvent.blur(input); await flush();
    await act(async () => { first.reject(new Error('First failed')); });
    expect(mocks.update).toHaveBeenCalledTimes(2);
    await act(async () => { second.resolve({ ...config, instructions: 'Second' }); });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(input); await flush();
    expect(mocks.update).toHaveBeenCalledTimes(2);
  }, 20000);
});

describe('assistant settings', () => {
  it('shows a load error and releases its status subscription', async () => {
    mocks.getConfig.mockRejectedValue(new Error('Configuration unavailable'));
    const view = await mount();
    expect(screen.getByRole('alert').textContent).toBe('Configuration unavailable');
    view.unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledOnce();
  }, 20000);

  it('edits instructions, switches permission tiers and custom rules, and controls the live interlock', async () => {
    await mount();
    const instructions = screen.getByRole('textbox', { name: 'Custom instructions' });
    fireEvent.change(instructions, { target: { value: 'Use title case.' } });
    fireEvent.blur(instructions);
    await flush();
    expect(mocks.update).toHaveBeenCalledWith({ instructions: 'Use title case.' });
    await choose('Permission tier', 'Read-only');
    expect(mocks.update).toHaveBeenCalledWith({ inApp: { matrix: matrixForTier('read-only'), showSafetyInterlock: true } });
    const write = screen.getByRole('group', { name: 'Write permission' });
    click('Ask', within(write));
    await flush();
    expect(mocks.update).toHaveBeenLastCalledWith({ inApp: { matrix: { ...matrixForTier('read-only'), write: 'ask' }, showSafetyInterlock: true } });
    const interlock = screen.getByRole('group', { name: 'Ask before broadcast while an output is live' });
    click('No', within(interlock));
    await flush();
    expect(mocks.update).toHaveBeenLastCalledWith({ inApp: { matrix: { ...matrixForTier('read-only'), write: 'ask' }, showSafetyInterlock: false } });
    const count = mocks.update.mock.calls.length;
    click('No', within(interlock));
    expect(mocks.update).toHaveBeenCalledTimes(count);
  }, 20000);

  it('grants and revokes folders, including cancellation and errors', async () => {
    await mount();
    expect(screen.getByText('No folders granted.')).toBeTruthy();
    mocks.grant.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...config, filesystem: { allowedRoots: ['/shows/one'] } });
    click('Add folder…'); await flush();
    expect(screen.getByText('No folders granted.')).toBeTruthy();
    click('Add folder…'); await flush();
    expect(screen.getByText('/shows/one')).toBeTruthy();
    mocks.revokeFolder.mockRejectedValueOnce(new Error('Cannot revoke')).mockResolvedValueOnce(undefined);
    click('Remove'); await flush();
    expect(screen.getByRole('alert').textContent).toBe('Cannot revoke');
    click('Remove'); await flush();
    expect(mocks.revokeFolder).toHaveBeenCalledWith({ path: '/shows/one' });
    expect(screen.getByText('No folders granted.')).toBeTruthy();
    mocks.grant.mockRejectedValueOnce(new Error('Folder picker unavailable'));
    click('Add folder…'); await flush();
    expect(screen.getByRole('alert').textContent).toBe('Folder picker unavailable');
    const longPath = '/shows/' + 'a'.repeat(80);
    mocks.grant.mockResolvedValueOnce({ ...config, filesystem: { allowedRoots: [longPath] } });
    click('Add folder…'); await flush();
    expect(screen.getByTitle(longPath).textContent).toContain('…');
  }, 20000);

  it('enables MCP and copies setup, token and config after client creation', async () => {
    await mount();
    mocks.enableMcp.mockImplementation(async ({ enabled }: { enabled: boolean }) => {
      mcp = { ...mcp, enabled, running: enabled }; return mcp;
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable MCP server' })); await flush();
    expect(screen.getByText('Running on http://127.0.0.1:43117/mcp')).toBeTruthy();
    click('Copy setup');
    expect(mocks.clipboard).toHaveBeenCalledWith(expect.stringContaining('Bearer <token>'));
    click('Add client');
    expect(screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Client name' }), { target: { value: '   ' } });
    click('Cancel');
    click('Add client');
    fireEvent.change(screen.getByRole('textbox', { name: 'Client name' }), { target: { value: ' Studio ' } });
    await choose('Permission tier', 'Read-only');
    mocks.createClient.mockImplementation(async () => {
      mcp = { ...mcp, clients: [client] };
      return { client, token: 'test-token', configSnippet: 'test-config' };
    });
    click('Create'); await flush();
    expect(mocks.createClient).toHaveBeenCalledWith({ name: 'Studio', tier: 'read-only' });
    click('Copy token'); click('Copy config'); click('Copy setup');
    expect(mocks.clipboard).toHaveBeenCalledWith('test-token');
    expect(mocks.clipboard).toHaveBeenCalledWith('test-config');
    expect(mocks.clipboard).toHaveBeenLastCalledWith(expect.stringContaining('Bearer test-token'));
    click('Done');
    expect(buildMcpSetupInstructions({ endpoint: 'http://127.0.0.1/mcp', token: 'test' })).toContain('Authorization:${AUTH_HEADER}');
  }, 20000);

  it('changes client permissions and revokes access only after confirmation', async () => {
    mcp = { ...mcp, clients: [client] };
    await mount();
    const row = screen.getByRole('row', { name: /Studio/ });
    expect(within(row).getByText('Never')).toBeTruthy();
    mocks.updateClient.mockResolvedValue(mcp);
    await choose('Studio permission tier', 'Off');
    expect(mocks.updateClient).toHaveBeenCalledWith({ clientId: 'client-1', permissions: { matrix: matrixForTier('off'), showSafetyInterlock: true } });
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    click('Revoke', within(row)); await flush();
    expect(mocks.revokeClient).not.toHaveBeenCalled();
    mocks.revokeClient.mockResolvedValue({ ...mcp, clients: [] });
    click('Revoke', within(row)); await flush();
    expect(mocks.revokeClient).toHaveBeenCalledWith({ clientId: 'client-1' });
    expect(screen.queryByRole('row', { name: /Studio/ })).toBeNull();
  }, 20000);

  it('surfaces MCP and permission update failures', async () => {
    mcp = { ...mcp, clients: [client] };
    await mount();
    mocks.update.mockRejectedValueOnce(new Error('Permission save failed'));
    click('Deny', within(screen.getByRole('group', { name: 'Read permission' })));
    await flush();
    expect(screen.getByRole('alert').textContent).toBe('Permission save failed');
    expect(within(screen.getByRole('group', { name: 'Read permission' })).getByRole('button', { name: 'Auto' }).getAttribute('aria-pressed')).toBe('true');
    mocks.enableMcp.mockRejectedValueOnce(new Error('Server unavailable'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable MCP server' })); await flush();
    expect(screen.getByText('Server unavailable')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Enable MCP server' }).getAttribute('aria-checked')).toBe('false');
    mocks.revokeClient.mockRejectedValueOnce(new Error('Revoke failed'));
    click('Revoke'); await flush();
    expect(screen.getByText('Revoke failed')).toBeTruthy();
  }, 20000);

  it('keeps an unsaved instruction draft available for retry after a failed save', async () => {
    await mount();
    const instructions = screen.getByRole('textbox', { name: 'Custom instructions' });
    mocks.update.mockRejectedValueOnce(new Error('Instructions unavailable'));
    fireEvent.change(instructions, { target: { value: 'Keep titles short.' } });
    fireEvent.blur(instructions); await flush();
    expect(screen.getByRole('alert').textContent).toBe('Instructions unavailable');
    expect((instructions as HTMLTextAreaElement).value).toBe('Keep titles short.');
    fireEvent.blur(instructions); await flush();
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  }, 20000);

  it('connects a provider, filters and selects models, validates and removes the connection', async () => {
    await mount();
    const row = screen.getByRole('group', { name: 'Anthropic connection' });
    expect(within(row).getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(row).getByRole('textbox', { name: 'Anthropic API key' }), { target: { value: 'test-key' } });
    mocks.setCredential.mockResolvedValue([{ provider: 'anthropic', hasKey: true, keyHint: '1234' }]);
    fireEvent.keyDown(within(row).getByRole('textbox', { name: 'Anthropic API key' }), { key: 'Enter' }); await flush();
    expect(mocks.setCredential).toHaveBeenCalledWith({ provider: 'anthropic', apiKey: 'test-key' });
    const models = screen.getByRole('group', { name: 'Anthropic models' });
    expect(within(models).getByText('200k context')).toBeTruthy();
    fireEvent.change(within(models).getByRole('textbox', { name: 'Filter Anthropic models' }), { target: { value: 'missing' } });
    expect(within(models).getByText('No matches')).toBeTruthy();
    fireEvent.change(within(models).getByRole('textbox', { name: 'Filter Anthropic models' }), { target: { value: 'Free' } });
    fireEvent.click(within(models).getByRole('checkbox', { name: /Free Test/ })); await flush();
    expect(mocks.update).toHaveBeenLastCalledWith({ composerModels: { anthropic: ['free-test'] } });
    click('Clear', within(models)); await flush();
    expect(mocks.update).toHaveBeenLastCalledWith({ composerModels: { anthropic: [] } });
    await choose('Anthropic default model', 'Claude Test');
    expect(mocks.update).toHaveBeenLastCalledWith({ provider: 'anthropic', model: 'claude-test' });
    click('Validate', within(models)); await flush();
    expect(within(models).getByText('Valid')).toBeTruthy();
    click('Refresh', within(models)); await flush();
    expect(mocks.listModels).toHaveBeenLastCalledWith({ provider: 'anthropic', baseUrl: null, refresh: true });
    mocks.deleteCredential.mockResolvedValue([]);
    click('Remove', within(screen.getByRole('group', { name: 'Anthropic connection' }))); await flush();
    expect(mocks.deleteCredential).toHaveBeenCalledWith({ provider: 'anthropic' });
    expect(screen.getByText('Add a connection to choose models.')).toBeTruthy();
  }, 20000);

  it('validates custom endpoints, cancels drafts and handles credential failures', async () => {
    config = { ...config, provider: 'anthropic', model: 'claude-test' };
    mocks.getCredentials.mockResolvedValue([{ provider: 'anthropic', hasKey: true, keyHint: '1234' }]);
    await mount();
    click('Add connection');
    await choose('Provider', 'OpenAI-compatible');
    let row = screen.getByRole('group', { name: 'OpenAI-compatible connection' });
    fireEvent.change(within(row).getByRole('textbox', { name: 'OpenAI-compatible API key' }), { target: { value: 'test-key' } });
    click('Save', within(row)); await flush();
    expect(within(row).getByRole('alert').textContent).toBe('Enter a base URL.');
    fireEvent.change(within(row).getByRole('textbox', { name: 'Base URL' }), { target: { value: 'ftp://example.invalid' } });
    click('Save', within(row)); await flush();
    expect(within(row).getByRole('alert').textContent).toBe('Enter a valid HTTP or HTTPS base URL.');
    click('Cancel', within(row));
    expect(screen.queryByRole('group', { name: 'OpenAI-compatible connection' })).toBeNull();
    click('Add connection');
    await choose('Provider', 'OpenAI-compatible');
    row = screen.getByRole('group', { name: 'OpenAI-compatible connection' });
    fireEvent.change(within(row).getByRole('textbox', { name: 'Base URL' }), { target: { value: 'https://example.invalid/v1' } });
    fireEvent.change(within(row).getByRole('textbox', { name: 'OpenAI-compatible API key' }), { target: { value: 'test-key' } });
    mocks.setCredential.mockRejectedValueOnce(new Error('Key rejected'));
    click('Save', within(row)); await flush();
    expect(mocks.update).toHaveBeenCalledWith({ providerBaseUrls: { 'openai-compatible': 'https://example.invalid/v1' } });
    expect(within(row).getByRole('alert').textContent).toBe('Key rejected');
    mocks.deleteCredential.mockRejectedValueOnce(new Error('Key cannot be removed'));
    click('Remove', within(screen.getByRole('group', { name: 'Anthropic connection' }))); await flush();
    expect(screen.getByText('Key cannot be removed')).toBeTruthy();
  }, 20000);

  it('retries model discovery and reports validation and preference save failures', async () => {
    config = { ...config, provider: 'anthropic', model: 'unlisted-model', composerModels: { anthropic: ['unlisted-model'] } };
    mocks.getCredentials.mockResolvedValue([{ provider: 'anthropic', hasKey: true, keyHint: null }]);
    mocks.listModels.mockRejectedValueOnce(new Error('Catalog offline')).mockResolvedValueOnce([model, freeModel]);
    await mount();
    const models = screen.getByRole('group', { name: 'Anthropic models' });
    expect(within(models).getByRole('alert').textContent).toBe('Catalog offline');
    expect(within(models).getByText('1 selected')).toBeTruthy();
    click('Retry', within(models)); await flush();
    expect(mocks.listModels).toHaveBeenLastCalledWith({ provider: 'anthropic', baseUrl: null, refresh: true });
    mocks.validate.mockRejectedValueOnce(new Error('Unavailable'));
    click('Validate', within(models)); await flush();
    expect(within(models).getByText('Unknown')).toBeTruthy();
    mocks.update.mockRejectedValueOnce(new Error('Cannot save selection'));
    fireEvent.click(within(models).getByRole('checkbox', { name: /Free Test/ })); await flush();
    expect(within(models).getByRole('alert').textContent).toBe('Cannot save selection');
    expect(within(models).getByText('1 selected')).toBeTruthy();
  }, 20000);

  it('shows custom client permissions and reports creation and status failures', async () => {
    const custom = { ...client, lastSeenAt: '2026-02-01T00:00:00Z',
      permissions: { ...client.permissions, matrix: { ...client.permissions.matrix, read: 'ask' as const } } };
    mcp = { ...mcp, endpoint: null, clients: [custom] };
    await mount();
    const row = screen.getByRole('row', { name: /Studio/ });
    expect(within(row).getByText('Custom')).toBeTruthy();
    click('Copy setup');
    expect(mocks.clipboard).toHaveBeenCalledWith(expect.stringContaining('http://127.0.0.1:43117/mcp'));
    mocks.updateClient.mockRejectedValueOnce(new Error('Permission update failed'));
    await choose('Studio permission tier', 'Off');
    expect(screen.getByRole('alert').textContent).toBe('Permission update failed');
    click('Add client');
    fireEvent.change(screen.getByRole('textbox', { name: 'Client name' }), { target: { value: 'Remote' } });
    mocks.createClient.mockRejectedValueOnce(new Error('Create failed')).mockResolvedValueOnce({ client, token: 'test-token', configSnippet: 'test-config' });
    click('Create'); await flush();
    expect(screen.getByRole('alert').textContent).toBe('Create failed');
    mocks.getMcp.mockRejectedValueOnce(new Error('Status unavailable'));
    click('Create'); await flush();
    expect(screen.getByText('Status unavailable')).toBeTruthy();
    expect(screen.getByText(/This token won/)).toBeTruthy();
    const receiveStatus = mocks.subscribe.mock.calls[0][0] as (status: AgentMcpStatus) => void;
    act(() => { receiveStatus({ ...mcp, enabled: true, running: true, endpoint: 'http://127.0.0.1:43117/mcp' }); });
    expect(screen.getByText('Running on http://127.0.0.1:43117/mcp')).toBeTruthy();
  }, 20000);
});
