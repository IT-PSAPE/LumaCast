// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultAgentConfig,
  type AgentCredentialStatus,
  type AgentMessagePart,
  type AgentModelInfo,
  type AgentThread,
  type AgentThreadEvent,
} from '@lumacast/agent-model';
import { AgentChatProvider } from '@renderer/features/agent';
import { AgentChatPopupGate } from '@renderer/features/agent/agent-chat-popup-gate';
import { AgentChatTrigger } from '../../../packages/agent-chat/src/chat/agent-chat-trigger';
import { denyAllAgentPermissionPrompts, getQueue, requestAgentPermission } from '../../../packages/agent-chat/src/permission-queue';

const gateway = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), picture: vi.fn(), create: vi.fn(), rename: vi.fn(), remove: vi.fn(), restore: vi.fn(), setModel: vi.fn(),
  send: vi.fn(), stop: vi.fn(), retry: vi.fn(), attach: vi.fn(), config: vi.fn(), credentials: vi.fn(), validate: vi.fn(), models: vi.fn(),
  listener: null as null | ((event: AgentThreadEvent) => void), settingsTab: vi.fn(), mode: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    platform: 'darwin', getPathForFile: (file: File) => '/dropped/' + file.name,
    agentListThreads: gateway.list, agentGetThread: gateway.get, agentGetPicture: gateway.picture, agentCreateThread: gateway.create,
    agentRenameThread: gateway.rename, agentDeleteThread: gateway.remove, agentRestoreThread: gateway.restore,
    agentSetThreadModel: gateway.setModel, agentSendMessage: gateway.send, agentStopGeneration: gateway.stop,
    agentRetryMessage: gateway.retry, agentAttachFiles: gateway.attach, agentGetConfig: gateway.config,
    agentGetCredentialStatus: gateway.credentials, agentValidateModel: gateway.validate, agentListModels: gateway.models,
    onAgentThreadEvent: (listener: (event: AgentThreadEvent) => void) => {
      gateway.listener = listener;
      return () => { gateway.listener = null; };
    },
  },
}));
vi.mock('@renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setSettingsTab: gateway.settingsTab, setWorkbenchMode: gateway.mode } }),
}));
vi.mock('@renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: { lyrics: [{ id: 'song', title: 'Morning Light' }], presentations: [], slides: [], slideElements: [] } }),
}));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlideData: () => ({ currentSlide: null }) }));

configure({ asyncUtilTimeout: 5000 });
afterAll(() => { configure({ asyncUtilTimeout: 1000 }); });

const date = '2026-01-02T00:00:00.000Z';
const thread = (id: string, messages: AgentThread['messages'] = []): AgentThread => ({
  id, title: 'Conversation ' + id, createdAt: date, updatedAt: date, messageCount: messages.length,
  provider: null, model: null, messages,
});
const model: AgentModelInfo = {
  id: 'gpt-4', label: 'GPT 4', vendor: 'openai', isFree: false,
  supportsTools: true, contextWindow: 8000, maxOutputTokens: 1000,
};
const credential = (overrides: Partial<AgentCredentialStatus> = {}): AgentCredentialStatus => ({
  provider: 'openai', connection: 'key', hasKey: true, keyHint: '1234', keyRejected: false, app: null, ...overrides,
});
const step = (overrides: Partial<Extract<AgentMessagePart, { type: 'tool_call' }>> = {}) => ({
  type: 'tool_call' as const, callId: 'step', actionId: 'playlist.delete', arguments: {}, status: 'succeeded' as const,
  result: null, error: null, startedAt: null, finishedAt: null, ...overrides,
});

function mount() {
  return render(<AgentChatProvider><AgentChatTrigger /><AgentChatPopupGate /></AgentChatProvider>);
}
function emit(event: AgentThreadEvent) { act(() => { gateway.listener?.(event); }); }
function start(threadId = 'a') { emit({ type: 'run_started', threadId, runId: 'run', assistantMessageId: 'answer' }); }
function finish(reason: 'completed' | 'stopped' | 'error' = 'completed', threadId = 'a') { emit({ type: 'run_finished', threadId, runId: 'run', reason }); }
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const composer = () => screen.getByLabelText<HTMLTextAreaElement>('Message the assistant');
const type = (value: string) => fireEvent.change(composer(), { target: { value } });
const title = (text: string) => screen.findByText(text, { selector: '[data-rename-field="display"]' });

async function openChat() {
  fireEvent.click(button(/^Assistant/));
  await screen.findByLabelText('Message the assistant');
}
async function openThread(id: string) {
  if (!screen.queryByRole('dialog', { name: 'Assistant' })) await openChat();
  if (!screen.queryByLabelText('Search chats')) fireEvent.click(button('History'));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Conversation ${id}.*message`) }));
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
  gateway.rename.mockImplementation(async ({ id, title: name }: { id: string; title: string }) => ({ ...thread(id), title: name }));
  gateway.remove.mockResolvedValue(undefined);
  gateway.restore.mockImplementation(async ({ id }: { id: string }) => thread(id));
  gateway.setModel.mockImplementation(async ({ id, ...choice }: { id: string; provider: 'openai' | null; model: string | null }) => ({ ...thread(id), ...choice }));
  gateway.send.mockResolvedValue(undefined);
  gateway.stop.mockResolvedValue(undefined);
  gateway.retry.mockResolvedValue({ runId: 'run' });
  gateway.config.mockResolvedValue({ ...createDefaultAgentConfig(), provider: 'openai', model: 'gpt-4' });
  gateway.credentials.mockResolvedValue([credential()]);
  gateway.validate.mockResolvedValue('valid');
  gateway.models.mockResolvedValue([model]);
});
afterEach(() => {
  cleanup();
  denyAllAgentPermissionPrompts();
  document.getElementById('overlay-root')?.remove();
  localStorage.clear();
});

describe('status-bar button', () => {
  it('says what the assistant is doing, and clears Done when the chat opens', async () => {
    mount();
    expect(button('Assistant').getAttribute('aria-expanded')).toBe('false');
    start();
    expect(button('Assistant, working').textContent).toBe('Working…');
    finish('stopped');
    expect(button('Assistant').textContent).toBe('Assistant');
    start();
    finish();
    expect(button('Assistant, done').textContent).toBe('Done');
    await openChat();
    expect(button('Assistant').getAttribute('aria-pressed')).toBe('true');
    expect(await title('Conversation a')).toBeTruthy();
    fireEvent.click(button('Assistant'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(button('Assistant').textContent).toBe('Assistant');
  }, 20000);

  it('announces a request from this chat, not from another app, and opens it', async () => {
    mount();
    act(() => { void requestAgentPermission({ principal: { kind: 'mcp', appName: 'Other' }, actionId: 'slide.take', params: {}, requestId: 'theirs' }); });
    expect(button('Assistant')).toBeTruthy();
    start('b');
    emit({ type: 'tool_call_updated', threadId: 'b', messageId: 'answer', part: step({ status: 'awaiting_permission' }) });
    let answer!: ReturnType<typeof requestAgentPermission>;
    act(() => { answer = requestAgentPermission({ principal: { kind: 'in-app', threadId: 'b' }, actionId: 'playlist.delete', params: {}, requestId: 'ours' }); });
    expect(button('Assistant, needs approval').textContent).toBe('Needs Approval');
    expect(screen.getByText('The assistant needs your approval').getAttribute('role')).toBe('status');
    await openChat();
    expect(await title('Conversation b')).toBeTruthy();
    // Shown as soon as the reply it belongs to is on screen.
    start('b');
    expect(await screen.findByRole('group', { name: 'Delete playlist?' })).toBeTruthy();
    expect(button('Assistant')).toBeTruthy();
    // Closing the chat keeps the question.
    fireEvent.click(button('Close'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(getQueue()).toHaveLength(2);
    await openChat();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow Once' }));
    await expect(answer).resolves.toBe('allow-once');
  }, 20000);
});

describe('writing and sending', () => {
  it('sends trimmed input, respects multiline and IME, and stops with Escape', async () => {
    mount();
    await openChat();
    expect(screen.getByText('Ask about your show')).toBeTruthy();
    expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
    type('  Hello\nworld  ');
    fireEvent.keyDown(composer(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true });
    expect(gateway.send).not.toHaveBeenCalled();
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await waitFor(() => expect(gateway.send).toHaveBeenCalledWith({ threadId: 'new', text: 'Hello\nworld' }));
    start('new');
    expect(screen.getByText('Thinking…')).toBeTruthy();
    expect(composer().placeholder).toBe('Reply while it works, or press Esc to stop');
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: '**Hello** there' });
    expect(screen.getByText('Hello', { selector: 'strong' })).toBeTruthy();
    composer().focus();
    fireEvent.keyDown(composer(), { key: 'Escape' });
    expect(gateway.stop).toHaveBeenCalledWith({ id: 'new' });
    expect(composer()).toBeTruthy();
    finish('stopped', 'new');
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByText('Writing…')).toBeNull();
    fireEvent.keyDown(composer(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }, 20000);

  it('closes instead of stopping when Escape was pressed elsewhere', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    mount();
    await openThread('a');
    start();
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(gateway.stop).not.toHaveBeenCalled();
    outside.remove();
  }, 20000);

  it('shows a message sent during a reply as waiting, then sends it', async () => {
    mount();
    await openThread('a');
    start();
    type('And slide 9');
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(composer().value).toBe('');
    expect(screen.getByText('Sends when this reply finishes')).toBeTruthy();
    expect(gateway.send).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(gateway.send).toHaveBeenCalledWith({ threadId: 'a', text: 'And slide 9' }));
    expect(screen.queryByText('Sends when this reply finishes')).toBeNull();
    expect(screen.getByText('And slide 9')).toBeTruthy();
  }, 20000);

  it('shows streamed text a few times a second, in order, and all of it at the end', async () => {
    mount();
    await openThread('a');
    const log = screen.getByRole('log');
    const say = (text: string) => emit({ type: 'text_delta', threadId: 'a', messageId: 'answer', text });
    vi.useFakeTimers();
    try {
      start();
      say('One');
      expect(log.textContent).toContain('One');
      let changes = 0;
      const observer = new MutationObserver(() => { changes++; });
      observer.observe(log, { subtree: true, childList: true, characterData: true });
      for (let count = 0; count < 50; count++) { say(' more'); await act(() => vi.advanceTimersByTimeAsync(10)); }
      observer.disconnect();
      expect(changes).toBeGreaterThan(3);
      expect(changes).toBeLessThanOrEqual(6);
      // What happens next comes after what was said before it.
      say(' before');
      emit({ type: 'tool_call_updated', threadId: 'a', messageId: 'answer', part: step({ status: 'running' }) });
      expect(log.textContent).toContain('more before');
      say('Last');
      say(' words');
      finish();
      expect(log.textContent).toContain('Last words');
      expect(log.textContent?.match(/ more/g)).toHaveLength(50);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes to the end for a message sent and a question asked, wherever the person had scrolled', async () => {
    mount();
    await openThread('a');
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
    const scrollAway = () => { for (const top of [800, 100]) { log.scrollTop = top; fireEvent.scroll(log); } };
    scrollAway();
    start();
    emit({ type: 'text_delta', threadId: 'a', messageId: 'answer', text: 'More' });
    expect(log.scrollTop).toBe(100);
    act(() => { void requestAgentPermission({ principal: { kind: 'in-app', threadId: 'a' }, actionId: 'playlist.delete', params: {}, requestId: 'ours' }); });
    expect(log.scrollTop).toBe(1000);
    act(() => denyAllAgentPermissionPrompts());
    scrollAway();
    finish();
    expect(log.scrollTop).toBe(100);
    type('Next');
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await waitFor(() => expect(gateway.send).toHaveBeenCalled());
    await waitFor(() => expect(log.scrollTop).toBe(1000));
    // The steps of a finished reply fold together, which changes its height.
    start();
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1200 });
    finish();
    expect(log.scrollTop).toBe(1200);
    // Its own scroll is reported late, when there is more below already.
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1600 });
    fireEvent.scroll(log);
    start();
    expect(log.scrollTop).toBe(1600);
  });

  it('puts a suggestion in the text field instead of sending it', async () => {
    mount();
    await openChat();
    fireEvent.click(button('Fix typos in Morning Light'));
    expect(composer().value).toBe('Fix typos in Morning Light');
    expect(document.activeElement).toBe(composer());
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('keeps unsent drafts with their chat, the new one included', async () => {
    mount();
    await openChat();
    type('New chat draft');
    await openThread('a');
    expect(composer().value).toBe('');
    type('Draft A');
    await openThread('b');
    expect(composer().value).toBe('');
    await openThread('a');
    expect(composer().value).toBe('Draft A');
    fireEvent.click(button('New chat'));
    expect(composer().value).toBe('New chat draft');
    expect(gateway.create).not.toHaveBeenCalled();
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('restores a failed message for review without sending it again', async () => {
    gateway.create.mockRejectedValueOnce(new Error('Disk full'));
    mount();
    await openChat();
    type('Keep my message');
    fireEvent.click(button('Send'));
    await screen.findByText('Disk full');
    expect(composer().value).toBe('');
    fireEvent.click(button('Restore Draft'));
    expect(composer().value).toBe('Keep my message');
    expect(screen.queryByText('Disk full')).toBeNull();
    expect(gateway.send).not.toHaveBeenCalled();
  }, 20000);

  it('refreshes uncertain delivery before offering manual recovery', async () => {
    gateway.send.mockRejectedValueOnce(new Error('Disconnected'));
    mount();
    await openThread('a');
    type('Maybe sent');
    fireEvent.click(button('Send'));
    await screen.findByText(/Couldn’t confirm message delivery/);
    gateway.get.mockResolvedValueOnce(thread('a', [{ id: 'persisted', role: 'user', parts: [{ type: 'text', text: 'Maybe sent' }], createdAt: date, usage: null }]));
    fireEvent.click(button('Refresh Conversation'));
    expect(await screen.findByText('Maybe sent')).toBeTruthy();
    expect(gateway.send).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText(/Couldn’t confirm message delivery/)).toBeNull();
  }, 20000);
});

describe('attached files', () => {
  const file = new File(['x'], 'run-sheet.pdf');
  const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };

  it('takes dropped files for itself, and sends them with the message', async () => {
    gateway.attach.mockResolvedValue({ attachments: [{ id: 'one', name: 'run-sheet.pdf' }], failed: [{ name: 'photo.png', message: 'Not a readable file.' }] });
    const reachedWindow = vi.fn();
    window.addEventListener('drop', reachedWindow);
    window.addEventListener('dragover', reachedWindow);
    mount();
    await openThread('a');
    const chat = screen.getByRole('dialog', { name: 'Assistant' });
    fireEvent.dragOver(chat, { dataTransfer });
    expect(screen.getByText('Drop to attach')).toBeTruthy();
    fireEvent.drop(chat, { dataTransfer });
    expect(screen.queryByText('Drop to attach')).toBeNull();
    expect(gateway.attach).toHaveBeenCalledWith({ paths: ['/dropped/run-sheet.pdf'] });
    expect(await screen.findByText('Couldn’t attach every file.')).toBeTruthy();
    expect(screen.getByText('photo.png: Not a readable file.')).toBeTruthy();
    expect(reachedWindow).not.toHaveBeenCalled();
    window.removeEventListener('drop', reachedWindow);
    window.removeEventListener('dragover', reachedWindow);

    expect(button('Remove run-sheet.pdf')).toBeTruthy();
    fireEvent.click(button('Send'));
    await waitFor(() => expect(gateway.send).toHaveBeenCalledWith({ threadId: 'a', text: '', attachmentIds: ['one'] }));
    expect(screen.queryByRole('button', { name: 'Remove run-sheet.pdf' })).toBeNull();
    expect(screen.getByText('run-sheet.pdf')).toBeTruthy();
  }, 20000);

  it('asks for files with the paperclip and lets one be removed', async () => {
    gateway.attach.mockResolvedValue({ attachments: [{ id: 'one', name: 'notes.md' }], failed: [] });
    mount();
    await openChat();
    fireEvent.click(button('Attach files'));
    expect(gateway.attach).toHaveBeenCalledWith({});
    fireEvent.click(await screen.findByRole('button', { name: 'Remove notes.md' }));
    expect(screen.queryByText('notes.md')).toBeNull();
    expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
  }, 20000);
});

it('shows a picture from a tool small, and larger when it is opened', async () => {
  gateway.picture.mockResolvedValue('data:image/jpeg;base64,eA==');
  mount();
  await openThread('a');
  start();
  emit({ type: 'tool_call_updated', threadId: 'a', messageId: 'answer', part: step({ pictures: [{ id: 'sheet', mimeType: 'image/jpeg' }] }) });
  const [opener] = await screen.findAllByRole('button', { name: /^Open / });
  expect(gateway.picture).toHaveBeenCalledExactlyOnceWith({ threadId: 'a', pictureId: 'sheet' });
  fireEvent.click(opener!);
  const larger = screen.getAllByRole('img').filter((image) => image.getAttribute('src') === 'data:image/jpeg;base64,eA==');
  expect(larger).toHaveLength(2);
}, 20000);

describe('when something is wrong', () => {
  async function fail(code: 'auth' | 'network' | 'invalid-model' | 'no-pictures' | 'internal', message = 'Raw message', part?: ReturnType<typeof step>) {
    mount();
    await openThread('a');
    start();
    if (part) emit({ type: 'tool_call_updated', threadId: 'a', messageId: 'answer', part });
    emit({ type: 'run_error', threadId: 'a', code, message });
    finish('error');
  }

  it('offers another model when this one can’t take pictures', async () => {
    await fail('no-pictures', 'This model can’t look at pictures. Choose another model.');
    expect(await screen.findByText('This model can’t look at pictures. Choose another model.')).toBeTruthy();
    expect(button('Retry')).toBeTruthy();
    fireEvent.click(button('Choose Model'));
    expect(await screen.findByRole('menu')).toBeTruthy();
  }, 20000);

  it('opens Settings when nothing is connected', async () => {
    gateway.credentials.mockResolvedValue([credential({ connection: null, hasKey: false, keyHint: null })]);
    mount();
    fireEvent.click(button('Assistant'));
    await screen.findByText('Connect a model to start chatting.');
    expect(screen.queryByLabelText('Message the assistant')).toBeNull();
    fireEvent.click(button('Set Up Assistant'));
    expect(gateway.settingsTab).toHaveBeenCalledWith('assistant');
    expect(gateway.mode).toHaveBeenCalledWith('settings');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }, 20000);

  it('sends a refused key to Settings', async () => {
    gateway.credentials.mockResolvedValue([credential({ keyRejected: true })]);
    await fail('auth');
    expect(screen.getByText('OpenAI didn’t accept your API key.')).toBeTruthy();
    expect(screen.getByText('It may have been revoked or expired. Nothing in your show changed.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Fix in Settings' }));
    expect(gateway.settingsTab).toHaveBeenCalledWith('assistant');
  }, 20000);

  it('blames the app, not a key, when chats run on it', async () => {
    gateway.credentials.mockResolvedValue([credential({
      connection: 'app', hasKey: false, keyHint: null, app: { name: 'Codex' } as AgentCredentialStatus['app'],
    })]);
    await fail('auth');
    expect(await screen.findByText('Codex isn’t signed in.')).toBeTruthy();
    expect(screen.queryByText(/API key/)).toBeNull();
  }, 20000);

  it('retries when the provider can’t be reached', async () => {
    await fail('network');
    expect(screen.getByText('Couldn’t reach OpenAI.')).toBeTruthy();
    expect(screen.getByText('Check the internet connection. Nothing in your show changed.')).toBeTruthy();
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(gateway.retry).toHaveBeenCalledWith({ id: 'a' }));
    await waitFor(() => expect(screen.queryByText('Couldn’t reach OpenAI.')).toBeNull());
  }, 20000);

  it('does not claim the show is unchanged after a step went through', async () => {
    await fail('internal', 'It broke.', step());
    expect(screen.getByText('It broke.')).toBeTruthy();
    expect(screen.queryByText(/Nothing in your show changed/)).toBeNull();
    expect(button('Retry')).toBeTruthy();
  }, 20000);

  it('offers another model when the chosen one is gone, keeping the chat', async () => {
    gateway.validate.mockResolvedValue('not-found');
    gateway.get.mockResolvedValue({ ...thread('a', [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'Earlier question' }], createdAt: date, usage: null }]), provider: 'openai', model: 'claude-3-opus' });
    mount();
    await openThread('a');
    expect(await screen.findByText('Claude 3 Opus is no longer available.')).toBeTruthy();
    expect(screen.getByText('Earlier question')).toBeTruthy();
    fireEvent.click(button('Choose Model'));
    expect(await screen.findByRole('menuitem', { name: /GPT 4/ })).toBeTruthy();
  }, 20000);

  it('offers another model when the chosen one cannot look at pictures, once it has said so too', async () => {
    const blind = { ...model, id: 'gpt-3.5', label: 'GPT 3.5', supportsPictures: false };
    gateway.models.mockResolvedValue([model, blind]);
    gateway.get.mockResolvedValue({ ...thread('a'), provider: 'openai', model: 'gpt-3.5' });
    mount();
    await openThread('a');
    await waitFor(() => expect(gateway.validate).toHaveBeenCalled());
    expect(screen.queryByText(/can’t look at pictures/)).toBeNull();
    gateway.validate.mockResolvedValue('no-pictures');
    start();
    finish();
    expect(await screen.findByText(/can’t look at pictures\./)).toBeTruthy();
    fireEvent.click(button('Choose Model'));
    expect(await screen.findByRole('menuitem', { name: /GPT 4/ })).toBeTruthy();
    // Only the one in use stays in the list, so that it is clear what is chosen.
    expect(screen.queryAllByRole('menuitem', { name: /3\.5/ }).length).toBeLessThanOrEqual(1);
  }, 20000);

  it('offers retries for failed settings, history and conversation loads', async () => {
    gateway.config.mockRejectedValueOnce(new Error('Settings offline'));
    gateway.list.mockRejectedValueOnce(new Error('History offline'));
    gateway.get.mockRejectedValueOnce(new Error('Conversation offline'));
    mount();
    fireEvent.click(button('Assistant'));
    await screen.findByText('Couldn’t load assistant settings.');
    fireEvent.click(button('Retry'));
    await screen.findByLabelText('Message the assistant');
    fireEvent.click(button('History'));
    await screen.findByText('Couldn’t load your chats.');
    fireEvent.click(button('Retry'));
    fireEvent.click(await screen.findByRole('button', { name: /Conversation a.*message/ }));
    await screen.findByText('Couldn’t load this chat.');
    fireEvent.click(button('Retry'));
    expect(await title('Conversation a')).toBeTruthy();
  }, 20000);

  it('reloads a failed panel without losing the chat', async () => {
    mount();
    await openThread('a');
    fireEvent(window, new CustomEvent('cast:simulate-panel-error', { detail: 'Chat' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(button('Reload panel'));
    expect(await title('Conversation a')).toBeTruthy();
  }, 20000);
});

describe('choosing a model', () => {
  it('sets the chat’s own model, and follows the default again when that is chosen', async () => {
    gateway.models.mockResolvedValue([model, { ...model, id: 'gpt-5:free', label: 'GPT 5', isFree: true }]);
    mount();
    await openThread('a');
    fireEvent.click(await screen.findByRole('button', { name: 'Model: GPT 4' }));
    expect(screen.queryByLabelText('Search models')).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: /GPT 5/ }));
    await waitFor(() => expect(gateway.setModel).toHaveBeenCalledWith({ id: 'a', provider: 'openai', model: 'gpt-5:free' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Model: GPT 5' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /GPT 4.*Default/ }));
    await waitFor(() => expect(gateway.setModel).toHaveBeenCalledWith({ id: 'a', provider: null, model: null }));
  }, 20000);

  it('groups connected providers, retries one that failed, and searches a long list', async () => {
    gateway.credentials.mockResolvedValue([credential(), credential({ provider: 'google' }), credential({ provider: 'anthropic', connection: null })]);
    gateway.models.mockImplementation(async ({ provider, refresh }: { provider: string; refresh?: boolean }) => {
      if (provider === 'google') return Array.from({ length: 12 }, (_, index) => ({ ...model, id: `gemini-${index}`, label: `Gemini ${index}`, vendor: 'google' }));
      if (!refresh) throw new Error('Offline');
      return [model];
    });
    mount();
    await openChat();
    fireEvent.click(await screen.findByRole('button', { name: /^Model: / }));
    const group = await screen.findByRole('group', { name: 'OpenAI' });
    expect(screen.queryByRole('group', { name: 'Anthropic' })).toBeNull();
    // The one in use stays on offer although the list failed to load.
    expect(within(group).getByRole('menuitem', { name: /Default/ })).toBeTruthy();
    fireEvent.click(await within(group).findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(gateway.models).toHaveBeenCalledWith({ provider: 'openai', baseUrl: null, refresh: true }));
    fireEvent.change(await screen.findByLabelText('Search models', { selector: 'input' }), { target: { value: 'gemini 11' } });
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    expect(screen.getByRole('menuitem', { name: 'Gemini 11' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Manage Models…' })).toBeTruthy();
  }, 20000);
});

describe('history', () => {
  it('renames in place, and Escape gives the old name back without closing the chat', async () => {
    mount();
    await openChat();
    fireEvent.click(button('History'));
    expect(screen.getByText('Chats')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Earlier' })).toBeTruthy();
    fireEvent.doubleClick(await title('Conversation a'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Discarded' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
    expect(gateway.rename).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Assistant' })).toBeTruthy();
    fireEvent.doubleClick(await title('Conversation a'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: ' Sunday ' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Enter' });
    await waitFor(() => expect(gateway.rename).toHaveBeenCalledWith({ id: 'a', title: 'Sunday' }));
    expect(await title('Sunday')).toBeTruthy();
    // Neither double-click opened the chat.
    expect(gateway.get).not.toHaveBeenCalled();
  }, 20000);

  it('tells one click on a name from a double-click', async () => {
    mount();
    await openChat();
    fireEvent.click(button('History'));
    const name = await title('Conversation a');
    fireEvent.click(name, { detail: 1 });
    expect(gateway.get).not.toHaveBeenCalled();
    fireEvent.click(name, { detail: 2 });
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(gateway.get).not.toHaveBeenCalled();
    fireEvent.click(name, { detail: 1 });
    await waitFor(() => expect(gateway.get).toHaveBeenCalledWith({ id: 'a' }));
  }, 20000);

  it('deletes without asking and undoes it', async () => {
    mount();
    await openThread('a');
    fireEvent.click(button('More for Conversation a'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Deleted “Conversation a”.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(gateway.remove).toHaveBeenCalledWith({ id: 'a' });
    expect(screen.queryByText('Conversation a')).toBeNull();
    fireEvent.click(button('Undo'));
    expect(await title('Conversation a')).toBeTruthy();
    expect(gateway.restore).toHaveBeenCalledWith({ id: 'a' });
    expect(screen.queryByText('Deleted “Conversation a”.')).toBeNull();
  }, 20000);

  it('searches by name and says how many match', async () => {
    mount();
    await openChat();
    fireEvent.click(button('History'));
    const search = await screen.findByLabelText('Search chats', { selector: 'input' });
    fireEvent.change(search, { target: { value: 'conversation' } });
    expect(screen.getByText('2 chats match “conversation”.')).toBeTruthy();
    fireEvent.change(search, { target: { value: ' B' } });
    expect(screen.getByText('1 chat matches “B”.')).toBeTruthy();
    expect(screen.queryByText('Conversation a')).toBeNull();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('No chats match “zzz”.')).toBeTruthy();
  }, 20000);

  it('says when there are no chats', async () => {
    gateway.list.mockResolvedValue([]);
    mount();
    await openChat();
    fireEvent.click(button('History'));
    expect(await screen.findByText('No chats yet')).toBeTruthy();
    expect(screen.queryByLabelText('Search chats')).toBeNull();
  }, 20000);
});

it('keeps the transcript still while scrolled up and follows again at the bottom', async () => {
  mount();
  await openThread('a');
  start();
  const log = screen.getByRole('log', { name: 'Conversation' });
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, value: 500 },
    clientHeight: { configurable: true, value: 100 },
  });
  // From the end, up.
  for (const top of [400, 20]) { log.scrollTop = top; fireEvent.scroll(log); }
  emit({ type: 'text_delta', threadId: 'a', messageId: 'answer', text: 'First' });
  expect(log.scrollTop).toBe(20);
  log.scrollTop = 400;
  fireEvent.scroll(log);
  emit({ type: 'text_delta', threadId: 'a', messageId: 'answer', text: ' second' });
  await waitFor(() => expect(log.scrollTop).toBe(500));
}, 20000);
