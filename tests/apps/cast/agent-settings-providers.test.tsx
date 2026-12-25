// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAgentConfig, type AgentConfig, type AgentCredentialStatus, type AgentModelInfo, type AgentProviderId, type AgentSettingsUpdate } from '@lumacast/agent-model';
import { AgentAppProvider, AssistantSettings, type SettingsPart } from '@lumacast/agent-chat';
import { castAgentApp } from '@renderer/features/agent/cast-agent-app';

const mocks = vi.hoisted(() => ({
  api: {
    platform: 'darwin', agentGetConfig: vi.fn(), agentGetCredentialStatus: vi.fn(), agentGetMcpStatus: vi.fn(), onAgentMcpStatus: vi.fn(),
    agentUpdateConfig: vi.fn(), agentSetCredential: vi.fn(), agentDeleteCredential: vi.fn(), agentUseProviderApp: vi.fn(),
    agentSignInProviderApp: vi.fn(), agentListModels: vi.fn(),
  },
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: mocks.api }));
vi.mock('@lumacast/ui', async (importOriginal) => ({ ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => vi.fn() }));
vi.mock('../../../packages/agent-chat/src/model-vendor-logo', () => ({ ModelVendorLogo: () => null }));
vi.mock('../../../packages/agent-chat/src/provider-logo', () => ({ ProviderLogo: () => null }));

let config: AgentConfig;
const status = (provider: AgentProviderId, patch: Partial<AgentCredentialStatus> = {}): AgentCredentialStatus => ({
  provider, connection: null, hasKey: false, keyHint: null, keyRejected: false, app: null, ...patch,
});
const withKey = (provider: AgentProviderId, patch: Partial<AgentCredentialStatus> = {}) => status(provider, { connection: 'key', hasKey: true, keyHint: '9c1e', ...patch });
const codex = (signedIn: boolean) => ({ name: 'Codex', signedIn });
const model = (id: string, label: string): AgentModelInfo => ({ id, label, vendor: null, contextWindow: null, maxOutputTokens: null, supportsTools: true, isFree: false });

beforeEach(() => {
  config = createDefaultAgentConfig();
  for (const mock of Object.values(mocks.api)) if (typeof mock !== 'string') mock.mockReset();
  mocks.api.onAgentMcpStatus.mockReturnValue(() => undefined);
  mocks.api.agentGetConfig.mockImplementation(async () => config);
  mocks.api.agentGetMcpStatus.mockResolvedValue({ enabled: false, running: false, endpoint: 'http://127.0.0.1:43117/mcp', apps: [], lastError: null });
  mocks.api.agentUpdateConfig.mockImplementation(async (patch: AgentSettingsUpdate) => (config = {
    ...config, ...patch, providerBaseUrls: { ...config.providerBaseUrls, ...patch.providerBaseUrls },
  }));
  mocks.api.agentListModels.mockResolvedValue([]);
});
afterEach(cleanup);

const flush = async () => { await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); }); };
async function mount(...statuses: AgentCredentialStatus[]) {
  await mountPart(undefined, ...statuses);
}
async function mountPart(part: SettingsPart | undefined, ...statuses: AgentCredentialStatus[]) {
  mocks.api.agentGetCredentialStatus.mockResolvedValue(statuses);
  render(<AgentAppProvider app={castAgentApp}><AssistantSettings part={part} /></AgentAppProvider>);
  await flush();
}
const chat = () => within(screen.getByRole('region', { name: 'Chat' }));
const row = (name: string) => within(chat().getByRole('group', { name }));
async function click(name: string, root: Pick<typeof screen, 'getByRole'> = chat()) {
  fireEvent.click(root.getByRole('button', { name }));
  await flush();
}
async function openMenu(provider: string) {
  await click(`More for ${provider}`);
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
}
async function choose(item: string) {
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
  await flush();
}
const keyField = (provider: string) => screen.getByLabelText<HTMLInputElement>(`${provider} key`);
async function saveKey(provider: string, value: string) {
  fireEvent.change(keyField(provider), { target: { value } });
  await click('Save');
}

describe('provider rows', () => {
  it('lists every provider in order, each with one button that says its state', async () => {
    await mount();
    const names = row('Providers').getAllByRole('group').map((group) => group.getAttribute('aria-label'));
    expect(names).toEqual(['Anthropic', 'OpenAI', 'Google Gemini', 'OpenCode Zen', 'Groq', 'OpenRouter', 'Other']);
    expect(chat().getAllByRole('button', { name: /^Connect / })).toHaveLength(7);
    expect(chat().queryByRole('button', { name: /^More for/ })).toBeNull();
  });

  it('shows a connected key and offers to change or remove it', async () => {
    await mount(withKey('groq'));
    expect(row('Groq').getByText('Key ends in 9c1e')).toBeTruthy();
    expect(chat().queryByRole('button', { name: 'Connect Groq' })).toBeNull();
    expect(await openMenu('Groq')).toEqual(['Change Key', 'Remove']);
    mocks.api.agentDeleteCredential.mockResolvedValueOnce([]);
    await choose('Remove');
    expect(mocks.api.agentDeleteCredential).toHaveBeenCalledWith({ provider: 'groq' });
    expect(chat().getByRole('button', { name: 'Connect Groq' })).toBeTruthy();
  });

  it('asks to reconnect when the provider stopped accepting the key', async () => {
    await mount(withKey('openai', { keyRejected: true }));
    expect(row('OpenAI').getByText('OpenAI stopped accepting this key.')).toBeTruthy();
    await click('Reconnect OpenAI');
    expect(keyField('OpenAI')).toBe(document.activeElement);
    expect(mocks.api.agentListModels).not.toHaveBeenCalled();
  });

  it('offers a signed-in app first, with a key behind the menu', async () => {
    await mount(status('openai', { app: codex(true) }));
    expect(row('OpenAI').getByText('Codex is on this Mac. Use it with your own plan.')).toBeTruthy();
    expect(await openMenu('OpenAI')).toEqual(['Use an API Key Instead']);
    await choose('Use an API Key Instead');
    expect(keyField('OpenAI')).toBeTruthy();
    await click('Cancel');
    mocks.api.agentUseProviderApp.mockResolvedValueOnce([status('openai', { connection: 'app', app: codex(true) })]);
    await click('Use Codex');
    expect(mocks.api.agentUseProviderApp).toHaveBeenCalledWith({ provider: 'openai', use: true });
    expect(row('OpenAI').getByText('Using Codex on this Mac. Runs on your ChatGPT plan.')).toBeTruthy();
  });

  it('goes back to a stored key without asking for it again', async () => {
    await mount(withKey('openai', { connection: 'app', app: codex(true) }));
    await openMenu('OpenAI');
    mocks.api.agentUseProviderApp.mockResolvedValueOnce([withKey('openai', { app: codex(true) })]);
    await choose('Use an API Key Instead');
    expect(mocks.api.agentUseProviderApp).toHaveBeenCalledWith({ provider: 'openai', use: false });
    expect(row('OpenAI').getByText('Key ends in 9c1e')).toBeTruthy();
    expect(await openMenu('OpenAI')).toEqual(['Use Codex', 'Change Key', 'Remove']);
  });

  it('shows a sign-in in progress until the app is connected', async () => {
    await mount(status('openai', { app: codex(false) }));
    expect(row('OpenAI').getByText('Codex is on this Mac. Sign in once to use your ChatGPT plan instead of a key.')).toBeTruthy();
    let finish!: (statuses: AgentCredentialStatus[]) => void;
    mocks.api.agentSignInProviderApp.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await click('Sign In to Codex');
    expect(chat().getByRole('button', { name: 'Signing in to Codex' }).getAttribute('aria-busy')).toBe('true');
    finish([status('openai', { connection: 'app', app: codex(true) })]);
    await flush();
    expect(row('OpenAI').getByText('Using Codex on this Mac. Runs on your ChatGPT plan.')).toBeTruthy();
  });

  it('can leave a sign-in, and shows one line when it fails', async () => {
    await mount(status('openai', { app: codex(false) }));
    let fail!: (error: Error) => void;
    mocks.api.agentSignInProviderApp.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    await click('Sign In to Codex');
    await click('Cancel');
    fail(new Error('Timed out'));
    await flush();
    expect(screen.queryByRole('alert')).toBeNull();
    mocks.api.agentSignInProviderApp.mockRejectedValueOnce(new Error('Codex could not open.'));
    await click('Sign In to Codex');
    expect(row('OpenAI').getByRole('alert').textContent).toBe('Codex could not open.');
    expect(chat().getByRole('button', { name: 'Sign In to Codex' }).hasAttribute('disabled')).toBe(false);
  });
});

describe('connecting with a key', () => {
  it('takes the key in a password field and saves it', async () => {
    await mount();
    await click('Connect Google Gemini');
    const field = keyField('Google Gemini');
    expect([field.type, field.placeholder]).toEqual(['password', 'Paste your Google AI key']);
    expect(screen.getByRole('link', { name: 'Get a key from Google AI Studio' }).getAttribute('href')).toBe('https://aistudio.google.com/api-keys');
    expect(chat().getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
    let finish!: (result: unknown) => void;
    mocks.api.agentSetCredential.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await saveKey('Google Gemini', ' test-key ');
    expect(mocks.api.agentSetCredential).toHaveBeenCalledWith({ provider: 'google', apiKey: 'test-key' });
    expect(chat().getByRole('button', { name: 'Save' }).getAttribute('aria-busy')).toBe('true');
    finish({ ok: true, statuses: [withKey('google')] });
    await flush();
    expect(row('Google Gemini').getByText('Key ends in 9c1e')).toBeTruthy();
    expect(document.activeElement).toBe(chat().getByRole('button', { name: 'More for Google Gemini' }));
    await openMenu('Google Gemini');
    await choose('Change Key');
    expect(keyField('Google Gemini').value).toBe('');
  });

  it.each([
    ['rejected', 'Google didn’t accept this key. Check it and try again.'],
    ['unreachable', 'Couldn’t reach Google. Check your connection and try again.'],
  ])('keeps the form open when the key is %s', async (reason, text) => {
    await mount();
    await click('Connect Google Gemini');
    mocks.api.agentSetCredential.mockResolvedValueOnce({ ok: false, reason, message: 'raw provider text' });
    await saveKey('Google Gemini', 'test-key');
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(keyField('Google Gemini').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('stops using the app once a key is saved instead', async () => {
    await mount(status('openai', { connection: 'app', app: codex(true) }));
    await openMenu('OpenAI');
    await choose('Use an API Key Instead');
    mocks.api.agentSetCredential.mockResolvedValueOnce({ ok: true, statuses: [withKey('openai', { connection: 'app', app: codex(true) })] });
    mocks.api.agentUseProviderApp.mockResolvedValueOnce([withKey('openai', { app: codex(true) })]);
    await saveKey('OpenAI', 'test-key');
    expect(mocks.api.agentUseProviderApp).toHaveBeenCalledWith({ provider: 'openai', use: false });
    expect(row('OpenAI').getByText('Key ends in 9c1e')).toBeTruthy();
  });

  it('asks Other for its address first and saves that before the key', async () => {
    await mount();
    await click('Connect Other');
    const address = screen.getByLabelText<HTMLInputElement>('Other server address');
    expect(document.activeElement).toBe(address);
    fireEvent.change(address, { target: { value: 'ftp://example.invalid' } });
    await saveKey('Other', 'any');
    expect(screen.getByRole('alert').textContent).toBe('Enter an address that starts with http:// or https://.');
    expect(mocks.api.agentSetCredential).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: 'http://localhost:1234/v1' } });
    mocks.api.agentSetCredential.mockResolvedValueOnce({ ok: true, statuses: [withKey('openai-compatible')] });
    await click('Save');
    expect(mocks.api.agentUpdateConfig).toHaveBeenCalledWith({ providerBaseUrls: { 'openai-compatible': 'http://localhost:1234/v1' } });
    expect(mocks.api.agentUpdateConfig.mock.invocationCallOrder[0]).toBeLessThan(mocks.api.agentSetCredential.mock.invocationCallOrder[0]);
  });

  it('connects a server that needs no key', async () => {
    await mount();
    await click('Connect Other');
    expect(chat().getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText('Other server address'), { target: { value: 'http://localhost:1234/v1' } });
    mocks.api.agentSetCredential.mockResolvedValueOnce({ ok: true, statuses: [withKey('openai-compatible', { keyHint: ' ' })] });
    await click('Save');
    expect(mocks.api.agentSetCredential).toHaveBeenCalledWith({ provider: 'openai-compatible', apiKey: ' ' });
    expect(row('Other').getByText('Connected without a key')).toBeTruthy();
  });

  it('changes only the address of a server that is already connected', async () => {
    config = { ...config, providerBaseUrls: { 'openai-compatible': 'http://localhost:1234/v1' } };
    await mount(withKey('openai-compatible'));
    await openMenu('Other');
    await choose('Change Server or Key');
    fireEvent.change(screen.getByLabelText('Other server address'), { target: { value: 'http://localhost:11434/v1' } });
    await click('Save');
    expect(config.providerBaseUrls['openai-compatible']).toBe('http://localhost:11434/v1');
    expect(mocks.api.agentSetCredential).not.toHaveBeenCalled();
  });

  it('asks OpenCode Zen for an address only when another one was saved before', async () => {
    config = { ...config, providerBaseUrls: { opencode: 'https://opencode.ai/zen/v1' } };
    await mount();
    await click('Connect OpenCode Zen');
    expect(screen.queryByLabelText('OpenCode Zen server address')).toBeNull();
    cleanup();
    config = { ...config, providerBaseUrls: { opencode: 'https://zen.example.invalid/v1' } };
    await mount();
    await click('Connect OpenCode Zen');
    expect(screen.getByLabelText<HTMLInputElement>('OpenCode Zen server address').value).toBe('https://zen.example.invalid/v1');
  });
});

describe('default model', () => {
  const search = () => screen.findByRole('combobox', { name: 'Search models' });

  it('cannot be chosen before a provider is connected', async () => {
    await mount();
    expect(chat().getByRole('button', { name: 'Default model: Choose a model' }).hasAttribute('disabled')).toBe(true);
  });

  it('finds a model by typing across connected providers and saves it', async () => {
    mocks.api.agentListModels.mockImplementation(async ({ provider }: { provider: AgentProviderId }) => (provider === 'openrouter'
      ? Array.from({ length: 40 }, (_, index) => model(`maker/model-${index}`, `Model ${index}`))
      : [model('claude-test', 'Claude Test')]));
    await mount(withKey('anthropic'), withKey('openrouter'));
    await click('Default model: Choose a model');
    const field = await search();
    expect(screen.getAllByRole('option')).toHaveLength(41);
    const models = within(screen.getByRole('listbox', { name: 'Models' }));
    expect(within(models.getByRole('group', { name: 'Anthropic' })).getAllByRole('option')).toHaveLength(1);
    fireEvent.change(field, { target: { value: 'model 3' } });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toContain('Model 39');
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter' });
    await flush();
    expect(mocks.api.agentUpdateConfig).toHaveBeenCalledWith({ provider: 'openrouter', model: 'maker/model-30' });
    expect(chat().getByRole('button', { name: 'Default model: Model 30' })).toBeTruthy();
    fireEvent.click(chat().getByRole('button', { name: 'Default model: Model 30' }));
    fireEvent.change(await search(), { target: { value: 'nothing' } });
    expect(screen.getByText('No models match.')).toBeTruthy();
  });

  it('leaves out models that cannot look at pictures', async () => {
    mocks.api.agentListModels.mockResolvedValue([{ ...model('sees', 'Sees'), supportsPictures: true }, { ...model('blind', 'Blind'), supportsPictures: false }, model('unknown', 'Unknown')]);
    await mount(withKey('openai'));
    await click('Default model: Choose a model');
    await search();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Sees', 'Unknown']);
  });

  it('shows the model main chose for a new connection', async () => {
    await mount();
    await click('Connect Groq');
    mocks.api.agentSetCredential.mockImplementationOnce(async () => {
      config = { ...config, provider: 'groq', model: 'gpt-oss-120b' };
      return { ok: true, statuses: [withKey('groq')] };
    });
    await saveKey('Groq', 'test-key');
    expect(chat().getByRole('button', { name: 'Default model: GPT Oss 120b' })).toBeTruthy();
  });

  it('keeps the saved model visible and offers Retry when a list fails', async () => {
    config = { ...config, provider: 'anthropic', model: 'claude-saved' };
    mocks.api.agentListModels.mockRejectedValueOnce(new Error('Offline'));
    await mount(withKey('anthropic'));
    await click('Default model: Claude Saved');
    await search();
    expect(screen.getByText('Couldn’t load these models.')).toBeTruthy();
    mocks.api.agentListModels.mockResolvedValueOnce([model('claude-test', 'Claude Test')]);
    await click('Retry Anthropic', screen);
    expect(mocks.api.agentListModels).toHaveBeenLastCalledWith({ provider: 'anthropic', refresh: true });
    expect(screen.getByRole('option', { name: 'Claude Test' })).toBeTruthy();
  });

  it('goes back to the previous model when saving fails', async () => {
    config = { ...config, provider: 'anthropic', model: 'claude-a' };
    mocks.api.agentListModels.mockResolvedValue([model('claude-a', 'Claude A'), model('claude-b', 'Claude B')]);
    await mount(withKey('anthropic'));
    await click('Default model: Claude A');
    await search();
    mocks.api.agentUpdateConfig.mockRejectedValueOnce(new Error('Disk full'));
    fireEvent.click(screen.getByRole('option', { name: 'Claude B' }));
    await flush();
    expect(chat().getByRole('button', { name: 'Default model: Claude A' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Disk full');
  });
});

describe('one part on a page of its own', () => {
  it.each([
    ['providers', 'Providers'], ['permissions', 'Permissions'], ['folders', 'Folders'], ['apps', 'Apps on this Mac'],
  ] as const)('shows only %s, and leaves its title to the page', async (part, name) => {
    await mountPart(part);
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual([expect.stringMatching(new RegExp(name, 'i'))]);
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
  });

  it('puts the default model and the instructions on the chat page', async () => {
    await mountPart('chat', withKey('openai'));
    expect(screen.getByRole('button', { name: /^Default model/ })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Connect / })).toBeNull();
  });
});
