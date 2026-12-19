// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@lumacast/ui';
import { createDefaultAgentConfig, type AgentThread, type AgentThreadEvent, type AgentModelInfo } from '@lumacast/protocol';
import { AgentChatProvider } from '@renderer/features/agent/chat/agent-chat-context';
import { AgentChatPopupGate } from '@renderer/features/agent/chat/agent-chat-popup-gate';
import { AgentChatTrigger } from '@renderer/features/agent/chat/agent-chat-trigger';

const gateway = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), create: vi.fn(), rename: vi.fn(), remove: vi.fn(), setModel: vi.fn(),
  send: vi.fn(), stop: vi.fn(), config: vi.fn(), credentials: vi.fn(), validate: vi.fn(), models: vi.fn(),
  listener: null as null | ((event: AgentThreadEvent) => void), settingsTab: vi.fn(), mode: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    agentListThreads: gateway.list, agentGetThread: gateway.get, agentCreateThread: gateway.create,
    agentRenameThread: gateway.rename, agentDeleteThread: gateway.remove, agentSetThreadModel: gateway.setModel,
    agentSendMessage: gateway.send, agentStopGeneration: gateway.stop, agentGetConfig: gateway.config,
    agentGetCredentialStatus: gateway.credentials, agentValidateModel: gateway.validate,
    agentListModels: gateway.models, onAgentThreadEvent: (listener: (event: AgentThreadEvent) => void) => {
      gateway.listener = listener;
      return () => { gateway.listener = null; };
    },
  },
}));
vi.mock('@renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setSettingsTab: gateway.settingsTab, setWorkbenchMode: gateway.mode } }),
}));

configure({ asyncUtilTimeout: 5000 });
afterAll(() => { configure({ asyncUtilTimeout: 1000 }); });

const date = '2026-01-02T00:00:00.000Z';
const thread = (id: string): AgentThread => ({
  id, title: 'Conversation ' + id, createdAt: date, updatedAt: date, messageCount: 0,
  provider: null, model: null, messages: [],
});
const model: AgentModelInfo = {
  id: 'gpt-4', label: 'GPT 4', vendor: 'openai', isFree: false,
  supportsTools: true, contextWindow: 8000, maxOutputTokens: 1000,
};
function mount() {
  return render(<ConfirmProvider><AgentChatProvider><AgentChatTrigger /><AgentChatPopupGate /></AgentChatProvider></ConfirmProvider>);
}
function emit(event: AgentThreadEvent) { act(() => { gateway.listener?.(event); }); }
async function openChat() {
  fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
  await screen.findByLabelText('Message the assistant');
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  const overlay = document.createElement('div');
  overlay.id = 'overlay-root';
  document.body.append(overlay);
  gateway.list.mockResolvedValue([thread('a'), thread('b')]);
  gateway.get.mockImplementation(async ({ id }: { id: string }) => thread(id));
  gateway.create.mockResolvedValue(thread('new'));
  gateway.rename.mockImplementation(async ({ id, title }: { id: string; title: string }) => ({ ...thread(id), title }));
  gateway.remove.mockResolvedValue(undefined);
  gateway.send.mockResolvedValue(undefined);
  gateway.stop.mockResolvedValue(undefined);
  gateway.config.mockResolvedValue({ ...createDefaultAgentConfig(), provider: 'openai', model: 'gpt-4' });
  gateway.credentials.mockResolvedValue([{ provider: 'openai', hasKey: true, keyHint: '1234' }]);
  gateway.validate.mockResolvedValue('valid');
  gateway.models.mockResolvedValue([model]);
});
afterEach(() => { cleanup(); document.getElementById('overlay-root')?.remove(); localStorage.clear(); });

describe('agent chat interface', () => {
  it('sends trimmed input, respects multiline and IME, and stops a streaming response', async () => {
    mount();
    await openChat();
    expect(screen.getByText('Ask the assistant anything')).toBeTruthy();
    const input = screen.getByLabelText('Message the assistant');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '  Hello\nworld  ' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(gateway.send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(gateway.send).toHaveBeenCalledWith({ threadId: 'new', text: 'Hello\nworld' }));
    expect(screen.getByText('Hello world').textContent).toContain('Hello');
    emit({ type: 'run_started', threadId: 'new', runId: 'run', assistantMessageId: 'answer' });
    expect(screen.getByText('Thinking…')).toBeTruthy();
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: '**Hello** there' });
    expect(screen.getByText('Hello', { selector: 'strong' })).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Next question' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(gateway.send).toHaveBeenCalledTimes(1);
    expect((input as HTMLTextAreaElement).value).toBe('Next question');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(gateway.stop).toHaveBeenCalledWith({ id: 'new' });
    expect(screen.getByLabelText('Message the assistant')).toBeTruthy();
    emit({ type: 'run_error', threadId: 'new', code: 'internal', message: 'Connection lost' });
    expect(screen.getByText('Connection lost')).toBeTruthy();
    emit({ type: 'run_finished', threadId: 'new', runId: 'run', reason: 'error' });
    expect(screen.queryByText('Thinking…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByLabelText('Message the assistant')).toBeNull());
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeTruthy();
  }, 20000);

  it('navigates threads, renames and confirms deletion', async () => {
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    const row = await screen.findByRole('button', { name: /Conversation a/ });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: ' ' });
    fireEvent.keyUp(row, { key: ' ' });
    await screen.findByText('Conversation a', { selector: '[data-rename-field="display"]' });
    fireEvent.doubleClick(screen.getByText('Conversation a', { selector: '[data-rename-field="display"]' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: ' Sunday ' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(gateway.rename).toHaveBeenCalledWith({ id: 'a', title: 'Sunday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    const updated = await screen.findByRole('button', { name: /Sunday/ });
    const deleteThread = within(updated.parentElement!).getByRole('button', { name: 'Delete thread' });
    act(() => deleteThread.focus());
    fireEvent.keyDown(deleteThread, { key: ' ' });
    expect(gateway.get).not.toHaveBeenCalledWith({ id: 'b' });
    fireEvent.keyUp(deleteThread, { key: ' ' });
    const dialog = await screen.findByRole('alertdialog', { name: /Delete "Sunday"/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(gateway.remove).not.toHaveBeenCalled();
    fireEvent.click(deleteThread);
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(gateway.remove).toHaveBeenCalledWith({ id: 'a' }));
    expect(screen.queryByText('Sunday')).toBeNull();
    expect(screen.getByText('Conversation b')).toBeTruthy();
  }, 20000);

  it('opens settings when credentials are missing', async () => {
    gateway.credentials.mockResolvedValue([]);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    await screen.findByText('Assistant isn’t configured.');
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(gateway.settingsTab).toHaveBeenCalledWith('assistant');
    expect(gateway.mode).toHaveBeenCalledWith('settings');
    await waitFor(() => expect(screen.queryByText('Assistant isn’t configured.')).toBeNull());
  }, 20000);

  it('retries failed model catalogs and shows model validation feedback', async () => {
    gateway.models.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([model]);
    gateway.validate.mockResolvedValue('not-found');
    mount();
    await openChat();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(gateway.models).toHaveBeenCalledWith({ provider: 'openai', baseUrl: null, refresh: true }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await screen.findByText(/Model gpt-4 is no longer available/);
    expect(screen.getByRole('button', { name: 'Model' })).toBeTruthy();
  }, 20000);

  it('selects a model or restores the default and uses the thread options menu', async () => {
    const alternative: AgentModelInfo = { ...model, id: 'gpt-5:free', label: 'GPT 5', isFree: true };
    gateway.models.mockResolvedValue([model, alternative]);
    gateway.setModel.mockImplementation(async ({ id, provider, model: selected }: { id: string; provider: 'openai' | null; model: string | null }) => ({
      ...thread(id), provider, model: selected,
    }));
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    await screen.findByText('Conversation a', { selector: '[data-rename-field="display"]' });
    fireEvent.click(screen.getByRole('button', { name: 'Model' }));
    const choice = await screen.findByRole('menuitem', { name: /GPT 5/ });
    fireEvent.click(choice);
    await waitFor(() => expect(gateway.setModel).toHaveBeenCalledWith({ id: 'a', provider: 'openai', model: 'gpt-5:free' }));
    fireEvent.click(screen.getByRole('button', { name: 'Model' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Default' }));
    await waitFor(() => expect(gateway.setModel).toHaveBeenCalledWith({ id: 'a', provider: null, model: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Thread options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Discarded' } });
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(gateway.rename).not.toHaveBeenCalled();
    expect(screen.getByText('Conversation a', { selector: '[data-rename-field="display"]' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thread options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(gateway.remove).toHaveBeenCalledWith({ id: 'a' }));
    expect(screen.getByText('Conversation b')).toBeTruthy();
  }, 20000);

  it('recovers a provider catalog inside the picker and keeps saved choices visible', async () => {
    gateway.config.mockResolvedValue({
      ...createDefaultAgentConfig(), provider: 'openai', model: 'gpt-4',
      composerModels: { openai: ['gpt-4', 'saved-model'] },
    });
    gateway.credentials.mockResolvedValue([
      { provider: 'openai', hasKey: true, keyHint: '1234' },
      { provider: 'google', hasKey: true, keyHint: '5678' },
    ]);
    gateway.models.mockImplementation(async ({ provider }: { provider: string }) => {
      if (provider === 'openai') throw new Error('Offline');
      return [];
    });
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Model' }));
    const group = await screen.findByRole('group', { name: 'OpenAI' });
    expect(within(group).getByRole('alert').getAttribute('title')).toBe('Offline');
    expect(within(group).getByRole('menuitem', { name: /Saved Model/i })).toBeTruthy();
    gateway.models.mockResolvedValue([model]);
    fireEvent.click(within(group).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(gateway.models).toHaveBeenCalledWith({ provider: 'openai', baseUrl: null, refresh: true }));
    await waitFor(() => expect(within(group).queryByRole('alert')).toBeNull());
    expect(within(group).getByRole('menuitem', { name: /GPT 4/ })).toBeTruthy();
    expect(screen.getByText('No models available.')).toBeTruthy();
  }, 20000);

  it('reloads a failed chat panel without disturbing the provider or selected thread', async () => {
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    await screen.findByText('Conversation a', { selector: '[data-rename-field="display"]' });
    fireEvent(window, new CustomEvent('cast:simulate-panel-error', { detail: 'Chat' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }));
    await screen.findByText('Conversation a', { selector: '[data-rename-field="display"]' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('Message the assistant')).toBeNull());
    expect(screen.getByRole('button', { name: 'Assistant' }).getAttribute('aria-pressed')).toBe('false');
  }, 20000);

  it('shows empty history and keeps tool activity grouped in the transcript', async () => {
    gateway.list.mockResolvedValue([]);
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    expect(screen.getByText('No conversations yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await screen.findByText('Conversation new', { selector: '[data-rename-field="display"]' });
    emit({ type: 'run_started', threadId: 'new', runId: 'run', assistantMessageId: 'answer' });
    const part = {
      type: 'tool_call' as const, callId: 'list', actionId: 'playlist.list', arguments: {},
      status: 'running' as const, result: null, error: null, startedAt: null, finishedAt: null,
    };
    emit({ type: 'tool_call_updated', threadId: 'new', messageId: 'answer', part });
    emit({ type: 'tool_call_updated', threadId: 'new', messageId: 'answer', part: { ...part, callId: 'other', status: 'denied', error: 'interlock' } });
    expect(screen.queryByText('Thinking…')).toBeNull();
    expect(screen.getByText('Blocked by the show-safety interlock')).toBeTruthy();
    emit({ type: 'tool_call_updated', threadId: 'new', messageId: 'answer', part: { ...part, status: 'succeeded', result: [{ name: 'Morning' }] } });
    expect(screen.getByText('Thinking…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '2 steps' }));
    expect(screen.queryByText('Blocked by the show-safety interlock')).toBeNull();
  }, 20000);

  it('restores a failed draft for manual review without sending it again', async () => {
    gateway.create.mockRejectedValueOnce(new Error('Disk full'));
    gateway.send.mockRejectedValueOnce(new Error('No API key is stored for openai.'));
    mount();
    await openChat();
    const input = screen.getByLabelText('Message the assistant') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Keep my message' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('alert');
    expect(input.value).toBe('');
    expect(gateway.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Restore draft' }));
    expect(input.value).toBe('Keep my message');
    expect(gateway.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(gateway.send).toHaveBeenCalledWith({ threadId: 'new', text: 'Keep my message' }));
    await screen.findByRole('alert');
    expect(screen.getByText('No API key is stored for openai.')).toBeTruthy();
    expect(gateway.send).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Restore draft' }));
    expect((screen.getByLabelText('Message the assistant') as HTMLTextAreaElement).value).toBe('Keep my message');
    expect(gateway.send).toHaveBeenCalledTimes(1);
  }, 20000);

  it('offers retries for failed settings, history and conversation loads', async () => {
    gateway.config.mockRejectedValueOnce(new Error('Settings offline'));
    gateway.list.mockRejectedValueOnce(new Error('History offline'));
    gateway.get.mockRejectedValueOnce(new Error('Conversation offline'));
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    await screen.findByText('Couldn’t load assistant settings.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByLabelText('Message the assistant');
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    await screen.findByText('Couldn’t load conversations.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    await screen.findByText('Couldn’t load conversation.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Conversation a', { selector: '[data-rename-field="display"]' });
  }, 20000);

  it('keeps unsent drafts separate while switching conversations and views', async () => {
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    const inputA = await screen.findByLabelText('Message the assistant');
    fireEvent.change(inputA, { target: { value: 'Draft A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation b/ }));
    const inputB = await screen.findByLabelText('Message the assistant') as HTMLTextAreaElement;
    expect(inputB.value).toBe('');
    fireEvent.change(inputB, { target: { value: 'Draft B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    expect((await screen.findByLabelText('Message the assistant') as HTMLTextAreaElement).value).toBe('Draft A');
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('carries an unassigned draft into a newly created conversation after browsing history', async () => {
    mount();
    await openChat();
    fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: 'New conversation draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    await screen.findByText('Unsent draft from a new conversation');
    expect((screen.getByLabelText('Message the assistant') as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await screen.findByText('Conversation new', { selector: '[data-rename-field="display"]' });
    expect((screen.getByLabelText('Message the assistant') as HTMLTextAreaElement).value).toBe('New conversation draft');
    expect(screen.queryByText('Unsent draft from a new conversation')).toBeNull();
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('restores an unassigned draft to an existing thread only by choice', async () => {
    mount();
    await openChat();
    fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: 'Unassigned draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    await screen.findByText('Unsent draft from a new conversation');
    const input = screen.getByLabelText('Message the assistant') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Existing draft' } });
    expect((screen.getByRole('button', { name: 'Restore draft here' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Restore draft here' }));
    expect(input.value).toBe('Unassigned draft');
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('discards an unassigned draft without sending or restoring it later', async () => {
    mount();
    await openChat();
    fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: 'Discard this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    await screen.findByText('Unsent draft from a new conversation');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('Discard this draft')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await screen.findByText('Conversation new', { selector: '[data-rename-field="display"]' });
    expect((screen.getByLabelText('Message the assistant') as HTMLTextAreaElement).value).toBe('');
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('keeps the transcript still while scrolled up and resumes following at the bottom', async () => {
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await screen.findByText('Conversation new', { selector: '[data-rename-field="display"]' });
    emit({ type: 'run_started', threadId: 'new', runId: 'run', assistantMessageId: 'answer' });
    const log = screen.getByRole('log', { name: 'Conversation' });
    Object.defineProperties(log, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 100 },
    });
    log.scrollTop = 20;
    fireEvent.scroll(log);
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: 'First' });
    expect(log.scrollTop).toBe(20);
    log.scrollTop = 400;
    fireEvent.scroll(log);
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: ' second' });
    expect(log.scrollTop).toBe(500);
    expect(screen.getByText('First second')).toBeTruthy();
  }, 20000);

  it('refreshes uncertain delivery before offering manual draft recovery', async () => {
    gateway.send.mockRejectedValueOnce(new Error('Disconnected'));
    mount();
    await openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Threads' }));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a/ }));
    const input = await screen.findByLabelText('Message the assistant');
    fireEvent.change(input, { target: { value: 'Maybe sent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/Couldn’t confirm message delivery/);
    gateway.get.mockResolvedValueOnce({
      ...thread('a'), messageCount: 1,
      messages: [{ id: 'persisted', role: 'user', parts: [{ type: 'text', text: 'Maybe sent' }], createdAt: date, usage: null }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh conversation' }));
    expect(await screen.findByText('Maybe sent')).toBeTruthy();
    expect(gateway.send).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/Couldn’t confirm message delivery/)).toBeNull();
  }, 20000);
});
