// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAgentConfig, type AgentThread, type AgentThreadEvent, type AgentMessagePart, type AgentModelInfo } from '@lumacast/protocol';
import { AgentChatProvider, useAgentChat } from '@renderer/features/agent/chat/agent-chat-context';
import { useModelCatalogs } from '@renderer/features/agent/chat/agent-chat-model-catalog';

const gateway = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), create: vi.fn(), rename: vi.fn(), remove: vi.fn(),
  setModel: vi.fn(), send: vi.fn(), stop: vi.fn(), config: vi.fn(), credentials: vi.fn(),
  validate: vi.fn(), models: vi.fn(), subscribe: vi.fn(), listener: null as null | ((event: AgentThreadEvent) => void),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    agentListThreads: gateway.list, agentGetThread: gateway.get, agentCreateThread: gateway.create,
    agentRenameThread: gateway.rename, agentDeleteThread: gateway.remove, agentSetThreadModel: gateway.setModel,
    agentSendMessage: gateway.send, agentStopGeneration: gateway.stop, agentGetConfig: gateway.config,
    agentGetCredentialStatus: gateway.credentials, agentValidateModel: gateway.validate, agentListModels: gateway.models,
    onAgentThreadEvent: gateway.subscribe,
  },
}));

const date = '2026-01-02T00:00:00.000Z';
function thread(id: string, updatedAt = date): AgentThread {
  return { id, title: 'Chat ' + id, createdAt: date, updatedAt, messageCount: 0, provider: null, model: null, messages: [] };
}
function tool(status: Extract<AgentMessagePart, { type: 'tool_call' }>['status']): Extract<AgentMessagePart, { type: 'tool_call' }> {
  return { type: 'tool_call', callId: 'call', actionId: 'playlist.list', arguments: {}, status, result: null, error: null, startedAt: null, finishedAt: null };
}
function wrapper({ children }: { children: ReactNode }) { return <AgentChatProvider>{children}</AgentChatProvider>; }
function emit(event: AgentThreadEvent) { act(() => { gateway.listener?.(event); }); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  gateway.list.mockResolvedValue([]);
  gateway.get.mockResolvedValue(null);
  gateway.create.mockImplementation(async () => thread('new'));
  gateway.remove.mockResolvedValue(undefined);
  gateway.send.mockResolvedValue(undefined);
  gateway.stop.mockResolvedValue(undefined);
  gateway.config.mockResolvedValue({ ...createDefaultAgentConfig(), provider: 'openai', model: 'gpt-4' });
  gateway.credentials.mockResolvedValue([{ provider: 'openai', hasKey: true, keyHint: '1234' }]);
  gateway.validate.mockResolvedValue('valid');
  gateway.models.mockResolvedValue([]);
  gateway.subscribe.mockImplementation((listener: (event: AgentThreadEvent) => void) => {
    gateway.listener = listener;
    return () => { gateway.listener = null; };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe('agent chat session', () => {
  it('restores a thread, refreshes settings on opening, and drops a missing saved thread', async () => {
    localStorage.setItem('lumacast.agent-chat.v1', JSON.stringify({ open: true, threadId: 'missing' }));
    const pending = deferred<AgentThread | null>();
    gateway.get.mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threadsLoading).toBe(false));
    expect(result.current.state.open).toBe(true);
    await waitFor(() => expect(result.current.state.config?.model).toBe('gpt-4'));
    expect(gateway.credentials).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(null); });
    expect(result.current.state.threadId).toBeNull();
    expect(JSON.parse(localStorage.getItem('lumacast.agent-chat.v1')!)).toEqual({ open: true, threadId: null });
    act(() => result.current.actions.close());
    act(() => result.current.actions.open());
    await waitFor(() => expect(gateway.credentials).toHaveBeenCalledTimes(2));
    unmount();
    expect(gateway.listener).toBeNull();
  });

  it.each(['{', 'null', '42', '{"open":"yes","threadId":7}'])('recovers from invalid stored state %s', async (stored) => {
    localStorage.setItem('lumacast.agent-chat.v1', stored);
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threadsLoading).toBe(false));
    expect(result.current.state).toMatchObject({ open: false, threadId: null, activeThread: null });
  });

  it('creates and sends optimistically, reconciles streamed text and tools, and finishes a run', async () => {
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threadsLoading).toBe(false));
    await act(async () => { await result.current.actions.send('Hello'); });
    expect(gateway.create).toHaveBeenCalledWith({ provider: null, model: null });
    expect(gateway.send).toHaveBeenCalledWith({ threadId: 'new', text: 'Hello' });
    expect(result.current.state.activeThread?.messages[0].parts).toEqual([{ type: 'text', text: 'Hello' }]);
    emit({ type: 'run_started', threadId: 'new', runId: 'run', assistantMessageId: 'answer' });
    expect(result.current.state).toMatchObject({ hasActiveRun: true, activeRunMessageId: 'answer' });
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: 'Look' });
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: ' here' });
    emit({ type: 'tool_call_updated', threadId: 'new', messageId: 'answer', part: tool('running') });
    emit({ type: 'tool_call_updated', threadId: 'new', messageId: 'answer', part: tool('succeeded') });
    emit({ type: 'text_delta', threadId: 'new', messageId: 'answer', text: ' done' });
    expect(result.current.state.activeThread?.messages[1].parts).toEqual([
      { type: 'text', text: 'Look here' }, tool('succeeded'), { type: 'text', text: ' done' },
    ]);
    await act(async () => { await result.current.actions.stop(); });
    expect(gateway.stop).toHaveBeenCalledWith({ id: 'new' });
    const final = { id: 'answer', role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'Final answer' }], createdAt: date, usage: null };
    emit({ type: 'message_completed', threadId: 'new', message: final });
    gateway.list.mockResolvedValue([{ ...thread('new'), title: 'Hello', messageCount: 2 }]);
    emit({ type: 'run_finished', threadId: 'new', runId: 'run', reason: 'completed' });
    await waitFor(() => expect(result.current.state.threads[0]?.title).toBe('Hello'));
    expect(result.current.state.activeThread?.messages[1]).toEqual(final);
    expect(result.current.state).toMatchObject({ hasActiveRun: false, activeRunMessageId: null });
  });

  it('handles out-of-order updates, errors and independent thread runs', async () => {
    gateway.get.mockResolvedValue(thread('a'));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    emit({ type: 'text_delta', threadId: 'a', messageId: 'late', text: 'Partial' });
    emit({ type: 'tool_call_updated', threadId: 'a', messageId: 'another', part: tool('pending') });
    emit({ type: 'run_error', threadId: 'a', code: 'internal', message: 'Failed early' });
    expect(result.current.state.activeThread?.messages.map((message) => message.parts)).toEqual([
      [{ type: 'text', text: 'Partial' }], [tool('pending')], [{ type: 'error', code: 'run_error', message: 'Failed early' }],
    ]);
    emit({ type: 'run_started', threadId: 'a', runId: 'ra', assistantMessageId: 'late' });
    emit({ type: 'run_started', threadId: 'other', runId: 'rb', assistantMessageId: 'b' });
    emit({ type: 'run_error', threadId: 'a', code: 'internal', message: 'Interrupted' });
    expect(result.current.state.activeThread?.messages[0].parts[1]).toEqual({ type: 'error', code: 'run_error', message: 'Interrupted' });
    expect(result.current.isRunning('other')).toBe(true);
    emit({ type: 'run_finished', threadId: 'a', runId: 'ra', reason: 'error' });
    expect(result.current.state.hasActiveRun).toBe(true);
    emit({ type: 'run_finished', threadId: 'other', runId: 'rb', reason: 'stopped' });
    expect(result.current.state.hasActiveRun).toBe(false);
  });

  it('renames, changes models, validates safely, and clears deleted active threads', async () => {
    const a = thread('a');
    gateway.list.mockResolvedValue([a, thread('b', '2026-01-03T00:00:00.000Z')]);
    gateway.get.mockResolvedValue(a);
    gateway.rename.mockResolvedValue({ ...a, title: 'Renamed' });
    gateway.setModel.mockResolvedValue({ ...a, title: 'Renamed', provider: 'anthropic', model: 'claude' });
    gateway.validate.mockRejectedValueOnce(new Error('offline')).mockResolvedValue('not-found');
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threads.map((item) => item.id)).toEqual(['b', 'a']));
    await act(async () => { result.current.actions.open(); await result.current.actions.selectThread('a'); });
    await waitFor(() => expect(gateway.validate).toHaveBeenCalled());
    expect(result.current.state.modelValidation).toBe('unknown');
    await act(async () => { await result.current.actions.renameThread('a', 'Renamed'); });
    expect(result.current.state.activeThread?.title).toBe('Renamed');
    await act(async () => { await result.current.actions.setThreadModel('a', 'anthropic', 'claude'); });
    await waitFor(() => expect(result.current.state.modelValidation).toBe('not-found'));
    expect(gateway.validate).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'anthropic', model: 'claude' }));
    emit({ type: 'run_started', threadId: 'a', runId: 'run', assistantMessageId: 'm' });
    act(() => result.current.actions.setView('threads'));
    await act(async () => { await result.current.actions.deleteThread('a'); });
    expect(result.current.state).toMatchObject({ threadId: null, activeThread: null, view: 'threads', hasActiveRun: false });
    expect(result.current.state.threads.map((item) => item.id)).toEqual(['b']);
  });

  it('ignores late restoration and validation after unmount or a newer selection', async () => {
    localStorage.setItem('lumacast.agent-chat.v1', JSON.stringify({ open: true, threadId: 'a' }));
    const restored = deferred<AgentThread | null>();
    gateway.get.mockReturnValueOnce(restored.promise).mockResolvedValueOnce(thread('b'));
    const validation = deferred<'not-found'>();
    gateway.validate.mockReturnValue(validation.promise);
    const { result, unmount } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('b'); });
    await waitFor(() => expect(gateway.validate).toHaveBeenCalled());
    await act(async () => { restored.resolve(null); });
    expect(result.current.state.threadId).toBe('b');
    unmount();
    await act(async () => { validation.resolve('not-found'); });
    expect(gateway.listener).toBeNull();
  });

  it('stops only when a thread is selected and toggles the popup', async () => {
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.stop(); });
    expect(gateway.stop).not.toHaveBeenCalled();
    act(() => result.current.actions.toggle());
    expect(result.current.state.open).toBe(true);
    act(() => result.current.actions.toggle());
    expect(result.current.state.open).toBe(false);
  });

  it('continues when browser storage is unavailable', async () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage full'); });
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threadsLoading).toBe(false));
    act(() => result.current.actions.open());
    expect(result.current.state.open).toBe(true);
    expect(read).toHaveBeenCalled();
    expect(write).toHaveBeenCalled();
  });

  it('updates summaries without loading their bodies and ignores events for unknown threads', async () => {
    gateway.list.mockResolvedValue([thread('a'), thread('b')]);
    gateway.rename.mockResolvedValue({ ...thread('b'), title: 'Updated' });
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threads).toHaveLength(2));
    await act(async () => { await result.current.actions.renameThread('b', 'Updated'); });
    expect(result.current.state.threads.map((item) => item.title)).toContain('Updated');
    emit({ type: 'text_delta', threadId: 'unknown', messageId: 'message', text: 'Ignored' });
    emit({ type: 'tool_call_updated', threadId: 'unknown', messageId: 'message', part: tool('running') });
    gateway.get.mockResolvedValue(thread('a'));
    await act(async () => { await result.current.actions.selectThread('a'); });
    await act(async () => { await result.current.actions.deleteThread('b'); });
    expect(result.current.state).toMatchObject({ threadId: 'a', view: 'transcript' });
    expect(result.current.state.threads.map((item) => item.id)).toEqual(['a']);
    const final = { id: 'completed', role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'Recovered' }], createdAt: date, usage: null };
    emit({ type: 'message_completed', threadId: 'a', message: final });
    expect(result.current.state.activeThread?.messages).toEqual([final]);
  });

  it('ignores a stale validation response after switching threads', async () => {
    const old = deferred<'not-found'>();
    gateway.get.mockImplementation(async ({ id }: { id: string }) => ({ ...thread(id), model: id, provider: 'openai' }));
    gateway.validate.mockReturnValueOnce(old.promise).mockResolvedValue('valid');
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { result.current.actions.open(); await result.current.actions.selectThread('a'); });
    await waitFor(() => expect(gateway.validate).toHaveBeenCalledTimes(1));
    await act(async () => { await result.current.actions.selectThread('b'); });
    await waitFor(() => expect(result.current.state.modelValidation).toBe('valid'));
    await act(async () => { old.resolve('not-found'); });
    expect(result.current.state).toMatchObject({ threadId: 'b', modelValidation: 'valid' });
  });

  it('retries failed list, settings and thread loads without losing the selected thread', async () => {
    localStorage.setItem('lumacast.agent-chat.v1', JSON.stringify({ open: true, threadId: 'a' }));
    gateway.list.mockRejectedValueOnce(new Error('List offline')).mockResolvedValue([thread('a')]);
    gateway.get.mockRejectedValueOnce(new Error('Thread offline')).mockResolvedValue(thread('a'));
    gateway.config.mockRejectedValueOnce(new Error('Settings offline'));
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state).toMatchObject({
      threadsError: 'List offline', configError: 'Settings offline', threadLoadError: { id: 'a', message: 'Thread offline' },
    }));
    act(() => result.current.actions.reloadConfig());
    await act(async () => {
      await result.current.actions.reloadThreads();
      await result.current.actions.selectThread('a');
    });
    await waitFor(() => expect(result.current.state.configError).toBeNull());
    expect(result.current.state).toMatchObject({ threadId: 'a', threadsError: null, threadLoadError: null });
    expect(result.current.state.activeThread?.id).toBe('a');
  });

  it('preserves failed sends for explicit recovery without changing the current thread', async () => {
    const send = deferred<{ runId: string }>();
    gateway.send.mockReturnValue(send.promise);
    gateway.get.mockImplementation(async ({ id }: { id: string }) => thread(id));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    act(() => { void result.current.actions.send('Keep this'); });
    expect(result.current.state.sending).toBe(true);
    act(() => { void result.current.actions.send('Duplicate'); });
    expect(gateway.send).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.actions.selectThread('b'); });
    // Rejecting an IPC call leaves delivery uncertain. No automatic retry occurs.
    await act(async () => { send.reject(new Error('Disconnected')); });
    expect(result.current.state).toMatchObject({ threadId: 'b', sendFailure: null });
    await act(async () => { await result.current.actions.selectThread('a'); });
    expect(result.current.state.sendFailure).toMatchObject({ threadId: 'a', text: 'Keep this', message: 'Disconnected' });
    expect(result.current.state.activeThread?.messages.some((message) => message.parts.some((part) => part.type === 'text' && part.text === 'Keep this'))).toBe(false);
    expect(gateway.send).toHaveBeenCalledTimes(1);
    const failure = result.current.state.sendFailure!;
    act(() => { result.current.actions.setDraft(failure.text); result.current.actions.dismissSendFailure(failure.id); });
    expect(result.current.state).toMatchObject({ draft: 'Keep this', sendFailure: null });
  });

  it('retains a draft when creating a conversation fails', async () => {
    gateway.create.mockRejectedValueOnce(new Error('Disk full'));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.send('Unsent draft'); });
    expect(result.current.state.sendFailure).toMatchObject({ threadId: null, text: 'Unsent draft', message: 'Disk full' });
    expect(gateway.send).not.toHaveBeenCalled();
    gateway.get.mockResolvedValue(thread('b'));
    await act(async () => { await result.current.actions.selectThread('b'); });
    expect(result.current.state.sendFailure?.text).toBe('Unsent draft');
  });

  it('keeps an in-flight draft recoverable if its conversation is deleted', async () => {
    const send = deferred<{ runId: string }>();
    gateway.send.mockReturnValue(send.promise);
    gateway.get.mockImplementation(async ({ id }: { id: string }) => thread(id));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    act(() => { void result.current.actions.send('Keep after deletion'); });
    await act(async () => { await result.current.actions.deleteThread('a'); });
    await act(async () => { await result.current.actions.selectThread('b'); });
    await act(async () => { send.reject(new Error('Disconnected')); });
    expect(result.current.state).toMatchObject({
      threadId: 'b', sendFailure: { threadId: null, operation: 'send', text: 'Keep after deletion' },
    });
    expect(gateway.send).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed send recoverable after deleting its conversation', async () => {
    gateway.get.mockImplementation(async ({ id }: { id: string }) => thread(id));
    gateway.send.mockRejectedValueOnce(new Error('Disconnected'));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    await act(async () => { await result.current.actions.send('Recover after deletion'); });
    expect(result.current.state.sendFailure?.threadId).toBe('a');
    await act(async () => { await result.current.actions.deleteThread('a'); });
    expect(result.current.state.sendFailure).toMatchObject({ threadId: null, operation: 'send', text: 'Recover after deletion' });
    await act(async () => { await result.current.actions.selectThread('b'); });
    const failure = result.current.state.sendFailure!;
    act(() => {
      result.current.actions.setDraft(failure.text);
      result.current.actions.dismissSendFailure(failure.id);
    });
    expect(result.current.state).toMatchObject({ threadId: 'b', draft: 'Recover after deletion', sendFailure: null });
    expect(gateway.send).toHaveBeenCalledTimes(1);
  });

  it('does not select a newly created thread after the user switches elsewhere', async () => {
    const creating = deferred<AgentThread>();
    gateway.create.mockReturnValue(creating.promise);
    gateway.get.mockResolvedValue(thread('b'));
    const { result } = renderHook(useAgentChat, { wrapper });
    act(() => { void result.current.actions.send('Hello'); });
    await act(async () => { await result.current.actions.selectThread('b'); });
    await act(async () => { creating.resolve(thread('new')); });
    expect(result.current.state.threadId).toBe('b');
    expect(gateway.send).toHaveBeenCalledWith({ threadId: 'new', text: 'Hello' });
  });

  it('reports mutation failures without applying changes or switching threads', async () => {
    gateway.get.mockResolvedValue(thread('a'));
    gateway.rename.mockRejectedValue(new Error('Rename failed'));
    gateway.setModel.mockRejectedValue(new Error('Model failed'));
    gateway.remove.mockRejectedValue(new Error('Delete failed'));
    gateway.stop.mockRejectedValue(new Error('Stop failed'));
    gateway.create.mockRejectedValue(new Error('Create failed'));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    await act(async () => { await result.current.actions.renameThread('a', 'New'); });
    expect(result.current.state.actionError).toContain('Rename failed');
    await act(async () => { await result.current.actions.setThreadModel('a', null, null); });
    expect(result.current.state.actionError).toContain('Model failed');
    await act(async () => { await result.current.actions.deleteThread('a'); });
    expect(result.current.state.actionError).toContain('Delete failed');
    await act(async () => { await result.current.actions.stop(); });
    expect(result.current.state.actionError).toContain('Stop failed');
    await act(async () => { await result.current.actions.createThread(); });
    expect(result.current.state.actionError).toContain('Create failed');
    expect(result.current.state.activeThread?.title).toBe('Chat a');
  });

  it('discards superseded model catalogs and recovers after a credential change', async () => {
    const old = deferred<AgentModelInfo[]>();
    const current: AgentModelInfo = {
      id: 'gpt-new', label: 'New model', vendor: 'openai', isFree: false, supportsTools: true,
      contextWindow: null, maxOutputTokens: null,
    };
    gateway.models.mockReturnValueOnce(old.promise).mockResolvedValueOnce([current]).mockRejectedValueOnce('Offline').mockResolvedValueOnce([current]);
    const { result, unmount } = renderHook(() => ({ chat: useAgentChat(), catalog: useModelCatalogs() }), { wrapper });
    act(() => result.current.chat.actions.open());
    await waitFor(() => expect(gateway.models).toHaveBeenCalledTimes(1));
    const key = result.current.catalog.catalogKey('openai');
    await act(async () => { result.current.catalog.loadCatalog('openai', key, null, true); });
    expect(result.current.catalog.catalogs[key].models).toEqual([current]);
    await act(async () => { old.resolve([]); });
    expect(result.current.catalog.catalogs[key].models).toEqual([current]);
    gateway.credentials.mockResolvedValue([{ provider: 'openai', hasKey: true, keyHint: '5678' }]);
    act(() => result.current.chat.actions.reloadConfig());
    await waitFor(() => expect(result.current.catalog.catalogs[result.current.catalog.catalogKey('openai')]?.error).toBe('Offline'));
    const nextKey = result.current.catalog.catalogKey('openai');
    await act(async () => { result.current.catalog.loadCatalog('openai', nextKey, null, true); });
    expect(result.current.catalog.catalogs[nextKey]).toEqual({ models: [current], loading: false, error: null });
    unmount();
  });

  it.each(['create', 'rename', 'delete', 'model'] as const)('replaces a stale list request after %s', async (mutation) => {
    const a = thread('a');
    const b = thread('b');
    gateway.list.mockResolvedValue([a, b]);
    gateway.rename.mockResolvedValue({ ...a, title: 'Updated' });
    gateway.setModel.mockResolvedValue({ ...a, provider: 'openai', model: 'new-model' });
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threads).toHaveLength(2));
    const stale = deferred<AgentThread[]>();
    const fresh = mutation === 'create' ? [thread('new'), a, b]
      : mutation === 'rename' ? [{ ...a, title: 'Updated' }, b]
        : mutation === 'delete' ? [b] : [{ ...a, provider: 'openai' as const, model: 'new-model' }, b];
    gateway.list.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(fresh);
    act(() => { void result.current.actions.reloadThreads(); });
    await act(async () => {
      if (mutation === 'create') await result.current.actions.createThread();
      if (mutation === 'rename') await result.current.actions.renameThread('a', 'Updated');
      if (mutation === 'delete') await result.current.actions.deleteThread('a');
      if (mutation === 'model') await result.current.actions.setThreadModel('a', 'openai', 'new-model');
    });
    await waitFor(() => expect(result.current.state.threads).toEqual(fresh));
    await act(async () => { stale.resolve([a, b]); });
    expect(result.current.state.threads).toEqual(fresh);
    expect(gateway.list).toHaveBeenCalledTimes(3);
  });

  it('refreshes a list that began before a send was acknowledged', async () => {
    const a = thread('a');
    gateway.list.mockResolvedValue([a]);
    gateway.get.mockResolvedValue(a);
    const { result } = renderHook(useAgentChat, { wrapper });
    await waitFor(() => expect(result.current.state.threads).toHaveLength(1));
    await act(async () => { await result.current.actions.selectThread('a'); });
    const stale = deferred<AgentThread[]>();
    gateway.list.mockReturnValueOnce(stale.promise).mockResolvedValueOnce([{ ...a, title: 'Hello', messageCount: 2 }]);
    act(() => { void result.current.actions.reloadThreads(); });
    await act(async () => { await result.current.actions.send('Hello'); });
    await waitFor(() => expect(result.current.state.threads[0].title).toBe('Hello'));
    await act(async () => { stale.resolve([a]); });
    expect(result.current.state.threads[0]).toMatchObject({ title: 'Hello', messageCount: 2 });
  });

  it('refreshes uncertain delivery while preserving live events and the current selection', async () => {
    gateway.get.mockImplementation(async ({ id }: { id: string }) => thread(id));
    gateway.send.mockRejectedValueOnce(new Error('Connection lost'));
    gateway.rename.mockResolvedValue({ ...thread('a'), title: 'Renamed' });
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    await act(async () => { await result.current.actions.send('Possibly delivered'); });
    const snapshot = deferred<AgentThread | null>();
    gateway.get.mockReturnValueOnce(snapshot.promise);
    act(() => { void result.current.actions.refreshThread('a'); });
    expect(result.current.state.refreshing).toBe(true);
    await act(async () => { await result.current.actions.send('Do not duplicate'); });
    expect(gateway.send).toHaveBeenCalledTimes(1);
    emit({ type: 'run_started', threadId: 'a', runId: 'run', assistantMessageId: 'answer' });
    emit({ type: 'text_delta', threadId: 'a', messageId: 'answer', text: 'Live response' });
    await act(async () => { await result.current.actions.renameThread('a', 'Renamed'); });
    await act(async () => { await result.current.actions.selectThread('b'); });
    const persisted: AgentThread = {
      ...thread('a'), messages: [
        { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Possibly delivered' }], createdAt: date, usage: null },
        { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Stale' }], createdAt: date, usage: null },
      ], messageCount: 2,
    };
    await act(async () => { snapshot.resolve(persisted); });
    expect(result.current.state.threadId).toBe('b');
    await act(async () => { await result.current.actions.selectThread('a'); });
    expect(result.current.state.activeThread?.title).toBe('Renamed');
    expect(result.current.state.activeThread?.messages.map((message) => message.parts)).toEqual([
      [{ type: 'text', text: 'Possibly delivered' }], [{ type: 'text', text: 'Live response' }],
    ]);
    expect(result.current.state.sendFailure?.text).toBe('Possibly delivered');
  });

  it('keeps the failed draft when refreshing fails and permits an explicit retry', async () => {
    gateway.get.mockResolvedValueOnce(thread('a')).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(null).mockResolvedValueOnce(thread('a'));
    gateway.send.mockRejectedValueOnce(new Error('Disconnected'));
    const { result } = renderHook(useAgentChat, { wrapper });
    await act(async () => { await result.current.actions.selectThread('a'); });
    await act(async () => { await result.current.actions.send('Draft'); });
    await act(async () => { await result.current.actions.refreshThread('a'); });
    expect(result.current.state).toMatchObject({ refreshError: 'Offline', refreshing: false });
    await act(async () => { await result.current.actions.refreshThread('a'); });
    expect(result.current.state.refreshError).toBe('Conversation no longer exists.');
    await act(async () => { await result.current.actions.refreshThread('a'); });
    expect(result.current.state).toMatchObject({ refreshError: null, refreshing: false });
    expect(result.current.state.sendFailure?.text).toBe('Draft');
    expect(gateway.send).toHaveBeenCalledTimes(1);
  });
});
