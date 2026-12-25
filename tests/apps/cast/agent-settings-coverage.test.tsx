// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentActionsInArea } from '@lumacast/commands';
import { createDefaultAgentConfig, type AgentConfig, type AgentMcpStatus, type AgentSetPermissionsInput, type AgentSettingsUpdate } from '@lumacast/agent-model';
import { agentRules } from '@lumacast/protocol';
import type { ConfirmOptions } from '@lumacast/ui';
import { AgentAppProvider, AssistantSettings } from '@lumacast/agent-chat';
import { castAgentApp } from '@renderer/features/agent/cast-agent-app';

const mocks = vi.hoisted(() => ({
  platform: 'darwin', confirm: vi.fn(), unsubscribe: vi.fn(),
  api: {
    agentGetConfig: vi.fn(), agentGetCredentialStatus: vi.fn(), agentGetMcpStatus: vi.fn(), onAgentMcpStatus: vi.fn(),
    agentUpdateConfig: vi.fn(), agentSetPermissions: vi.fn(), agentGrantFilesystemRoot: vi.fn(), agentRevokeFilesystemRoot: vi.fn(),
    agentSetMcpEnabled: vi.fn(), agentCopyMcpInstruction: vi.fn(), agentResetMcpKey: vi.fn(), agentListModels: vi.fn(),
  },
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { ...mocks.api, get platform() { return mocks.platform; } } }));
vi.mock('@lumacast/ui', async (importOriginal) => ({ ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => mocks.confirm }));
vi.mock('../../../packages/agent-chat/src/model-vendor-logo', () => ({ ModelVendorLogo: () => null }));
vi.mock('../../../packages/agent-chat/src/provider-logo', () => ({ ProviderLogo: ({ provider }: { provider: string }) => <i data-testid={`logo-${provider}`} /> }));

let config: AgentConfig;
let mcp: AgentMcpStatus;

beforeEach(() => {
  config = createDefaultAgentConfig();
  mcp = { enabled: false, running: false, endpoint: 'http://127.0.0.1:43117/mcp', apps: [], lastError: null };
  mocks.platform = 'darwin';
  mocks.confirm.mockReset();
  mocks.unsubscribe.mockReset();
  for (const mock of Object.values(mocks.api)) mock.mockReset();
  mocks.api.onAgentMcpStatus.mockReturnValue(mocks.unsubscribe);
  mocks.api.agentGetConfig.mockImplementation(async () => config);
  mocks.api.agentGetCredentialStatus.mockResolvedValue([]);
  mocks.api.agentGetMcpStatus.mockImplementation(async () => mcp);
  mocks.api.agentUpdateConfig.mockImplementation(async (patch: AgentSettingsUpdate) => (config = { ...config, ...patch }));
  mocks.api.agentSetPermissions.mockImplementation(async ({ ruleSet, rules }: AgentSetPermissionsInput) => (config = {
    ...config, permissions: { ...config.permissions, [ruleSet]: agentRules.apply(ruleSet, config.permissions[ruleSet], rules) },
  }));
  mocks.api.agentSetMcpEnabled.mockImplementation(async ({ enabled }: { enabled: boolean }) => (mcp = { ...mcp, enabled, running: enabled }));
  mocks.api.agentCopyMcpInstruction.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const flush = async () => { await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); }); };
async function mount() {
  const view = render(<AgentAppProvider app={castAgentApp}><AssistantSettings /></AgentAppProvider>);
  await flush();
  return view;
}
async function click(name: string | RegExp, root: Pick<typeof screen, 'getByRole'> = screen) {
  fireEvent.click(root.getByRole('button', { name }));
  await flush();
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}
const instructionsField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Instructions' });
async function writeInstructions(value: string) {
  fireEvent.change(instructionsField(), { target: { value } });
  fireEvent.blur(instructionsField());
  await flush();
}
/** An area's button reads its name, then its sentence. */
const areaSentence = (name: string, expanded = false) => screen.getByRole('button', { name: new RegExp(`^${name}`), expanded }).textContent?.slice(name.length);
async function openThemes() {
  fireEvent.click(screen.getByRole('button', { name: /^Themes/, expanded: false }));
  await flush();
}
const rule = (name: string) => within(screen.getByRole('group', { name }));
const selectedRule = (name: string) => rule(name).queryAllByRole('button', { pressed: true }).map((button) => button.textContent);

describe('loading', () => {
  it('offers Retry when the settings cannot be read', async () => {
    mocks.api.agentGetConfig.mockRejectedValueOnce(new Error('Unreadable'));
    const view = await mount();
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t load the assistant’s settings.');
    await click('Retry');
    expect(screen.getByRole('heading', { name: 'Chat' })).toBeTruthy();
    view.unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledOnce();
  });

  it('says "this computer" outside macOS', async () => {
    mocks.platform = 'win32';
    const { container } = await mount();
    expect(screen.getByRole('heading', { name: 'Apps on this computer' })).toBeTruthy();
    expect(container.textContent).not.toContain('this Mac');
  });
});

describe('instructions', () => {
  it('saves on leaving the field, once per edit', async () => {
    await mount();
    await writeInstructions('We use the NIV.');
    expect(mocks.api.agentUpdateConfig).toHaveBeenCalledWith({ instructions: 'We use the NIV.' });
    fireEvent.blur(instructionsField());
    await flush();
    expect(mocks.api.agentUpdateConfig).toHaveBeenCalledTimes(1);
  });

  it('keeps the text after a failed save so leaving the field again retries', async () => {
    await mount();
    mocks.api.agentUpdateConfig.mockRejectedValueOnce(new Error('Disk full'));
    await writeInstructions('Keep titles short.');
    expect(screen.getByRole('alert').textContent).toBe('Disk full');
    expect(instructionsField().value).toBe('Keep titles short.');
    fireEvent.blur(instructionsField());
    await flush();
    expect(config.instructions).toBe('Keep titles short.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('finishes saves from a closed page before the reopened one loads', async () => {
    const first = deferred<AgentConfig>();
    mocks.api.agentUpdateConfig.mockReturnValueOnce(first.promise);
    const original = await mount();
    await writeInstructions('First');
    await writeInstructions('Second');
    expect(mocks.api.agentUpdateConfig).toHaveBeenCalledTimes(1);
    original.unmount();
    await mount();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(mocks.api.agentGetConfig).toHaveBeenCalledTimes(1);
    first.resolve({ ...config, instructions: 'First' });
    await flush();
    await flush();
    expect(instructionsField().value).toBe('Second');
  });
});

describe('permissions', () => {
  it('describes each area in a sentence and selects a rule only when its actions agree', async () => {
    await mount();
    const output = agentActionsInArea('live-output');
    const asking = output.filter((id) => agentRules.defaultPermission('chat', id) === 'ask').length;
    expect(areaSentence('Live output')).toBe(`${output.length} actions. ${asking} ask first.`);
    expect(selectedRule('Live output')).toEqual([]);
    expect(areaSentence('App and navigation')).toMatch(/^\d+ actions\. All allowed\.$/);
    expect(selectedRule('App and navigation')).toEqual(['Allow']);
  });

  it('sets a whole area, sending only the actions that change', async () => {
    await mount();
    const actions = agentActionsInArea('timers');
    await click('Ask', rule('Timers'));
    const changed = actions.filter((id) => agentRules.defaultPermission('chat', id) !== 'ask');
    expect(mocks.api.agentSetPermissions).toHaveBeenCalledWith({ ruleSet: 'chat', rules: Object.fromEntries(changed.map((id) => [id, 'ask'])) });
    expect(selectedRule('Timers')).toEqual(['Ask']);
    expect(areaSentence('Timers')).toBe(`${actions.length} actions. All ask first.`);
  });

  it('opens an area to one rule per action', async () => {
    await mount();
    await openThemes();
    expect(selectedRule('Delete theme')).toEqual(['Ask']);
    await click('Block', rule('Delete theme'));
    expect(mocks.api.agentSetPermissions).toHaveBeenCalledWith({ ruleSet: 'chat', rules: { 'theme.delete': 'deny' } });
    expect(areaSentence('Themes', true)).toMatch(/^\d+ actions\. 1 is blocked\.$/);
  });

  it('keeps separate rules for apps on this computer', async () => {
    await mount();
    const permissions = within(screen.getByRole('region', { name: 'Permissions' }));
    await click('Apps on this Mac', permissions);
    await click('Block', rule('Media'));
    expect(mocks.api.agentSetPermissions.mock.calls[0][0].ruleSet).toBe('apps');
    expect(selectedRule('Media')).toEqual(['Block']);
    await click('Your chat', permissions);
    expect(selectedRule('Media')).toEqual([]);
  });

  it.each([true, false])('goes back to what was saved when a later change fails (first one worked: %s)', async (firstWorks) => {
    const first = deferred<AgentConfig>();
    await mount();
    mocks.api.agentSetPermissions.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('Second failed'));
    await click('Block', rule('Timers'));
    await click('Block', rule('Themes'));
    expect(selectedRule('Themes')).toEqual(['Block']);
    expect(mocks.api.agentSetPermissions).toHaveBeenCalledTimes(1);
    const blocked = Object.fromEntries(agentActionsInArea('timers').map((id) => [id, 'deny' as const]));
    if (firstWorks) first.resolve({ ...config, permissions: { ...config.permissions, chat: blocked } });
    else first.reject(new Error('First failed'));
    await flush();
    await flush();
    expect(selectedRule('Timers')).toEqual(firstWorks ? ['Block'] : []);
    expect(selectedRule('Themes')).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Second failed');
  });

  it('shows an Always Allow given in the chat once the window is focused again', async () => {
    await mount();
    await openThemes();
    config = { ...config, permissions: { ...config.permissions, chat: { 'theme.delete': 'auto' } } };
    fireEvent.focus(window);
    await flush();
    expect(selectedRule('Delete theme')).toEqual(['Allow']);
  });
});

describe('folders', () => {
  it('adds, shows and removes folders, and says they are only opened from', async () => {
    await mount();
    const folders = within(screen.getByRole('region', { name: 'Folders' }));
    mocks.api.agentGrantFilesystemRoot.mockResolvedValueOnce(null);
    await click('Add Folder…', folders);
    expect(screen.queryByText('Open only')).toBeNull();
    const path = '/Users/someone/Documents/Services';
    mocks.api.agentGrantFilesystemRoot.mockResolvedValueOnce({ ...config, filesystem: { allowedRoots: [path] } });
    await click('Add Folder…', folders);
    expect(screen.getByTitle(path).textContent).toBe('~/Documents/Services');
    expect(screen.getByText('Open only')).toBeTruthy();
    mocks.api.agentRevokeFilesystemRoot.mockResolvedValueOnce(config);
    await click('More for ~/Documents/Services', folders);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await flush();
    expect(mocks.api.agentRevokeFilesystemRoot).toHaveBeenCalledWith({ path });
    expect(screen.queryByTitle(path)).toBeNull();
  });
});

describe('apps on this Mac', () => {
  const toggle = () => screen.getByRole('switch', { name: 'Allow apps on this Mac' });

  it('shows only the switch until apps are allowed', async () => {
    await mount();
    expect(screen.queryByText('Connect an app')).toBeNull();
    fireEvent.click(toggle());
    await flush();
    expect(mocks.api.agentSetMcpEnabled).toHaveBeenCalledWith({ enabled: true });
    expect(screen.getByText('Add LumaCast as an MCP server. It runs at http://127.0.0.1:43117/mcp and every request needs the header Authorization: Bearer ….')).toBeTruthy();
    expect(screen.queryByText('Connected')).toBeNull();
  });

  it('turns the switch back and says why when the server cannot start', async () => {
    await mount();
    mocks.api.agentSetMcpEnabled.mockRejectedValueOnce(new Error('Server unavailable'));
    fireEvent.click(toggle());
    await flush();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('alert').textContent).toBe('Server unavailable');
  });

  it('has main copy the instruction and says so in the button', async () => {
    mcp = { ...mcp, enabled: true, running: true };
    await mount();
    const connect = within(screen.getByRole('group', { name: 'Connect an app' }));
    vi.useFakeTimers();
    await click('Copy Instruction', connect);
    expect(mocks.api.agentCopyMcpInstruction).toHaveBeenCalledWith({ format: 'instruction' });
    expect(connect.getByRole('button', { name: 'Copied' })).toBeTruthy();
    act(() => { vi.advanceTimersByTime(2000); });
    await click('Copy Command', connect);
    expect(mocks.api.agentCopyMcpInstruction).toHaveBeenLastCalledWith({ format: 'claude-code' });
    expect(connect.getByRole('button', { name: 'Copy Instruction' })).toBeTruthy();
  });

  it('lists connected apps as they come and go', async () => {
    mcp = { ...mcp, enabled: true, running: true, lastError: 'Port 43117 was taken.' };
    await mount();
    expect(screen.getByRole('alert').textContent).toBe('Port 43117 was taken.');
    const receive = mocks.api.onAgentMcpStatus.mock.calls[0][0] as (status: AgentMcpStatus) => void;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    act(() => receive({ ...mcp, lastError: null, apps: [
      { name: 'Claude Code', connected: true, lastUsedAt: new Date().toISOString() },
      { name: 'Codex', connected: false, lastUsedAt: yesterday },
      { name: 'Studio Helper', connected: false, lastUsedAt: '2020-03-02T12:00:00Z' },
    ] }));
    const connected = within(screen.getByRole('group', { name: 'Connected' }));
    expect(connected.getByText('Connected now')).toBeTruthy();
    expect(connected.getByText('Last used yesterday')).toBeTruthy();
    expect(connected.getByText('Last used March 2, 2020')).toBeTruthy();
    expect(['logo-anthropic', 'logo-openai', 'logo-openai-compatible'].every((id) => connected.queryByTestId(id))).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resets the key only from the confirmation', async () => {
    mcp = { ...mcp, enabled: true, running: true, apps: [{ name: 'Codex', connected: true, lastUsedAt: new Date().toISOString() }] };
    await mount();
    await click('Reset Key…');
    expect(mocks.api.agentResetMcpKey).not.toHaveBeenCalled();
    mocks.api.agentResetMcpKey.mockResolvedValueOnce({ ...mcp, apps: [] });
    const options = mocks.confirm.mock.calls[0][0] as ConfirmOptions;
    await act(async () => { await options.onConfirm?.(); });
    expect(mocks.api.agentResetMcpKey).toHaveBeenCalledOnce();
    expect(screen.queryByRole('group', { name: 'Connected' })).toBeNull();
  });
});
