// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { AgentActionRequest } from '@lumacast/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InvalidActionParamsError } from '../../../apps/cast/renderer/application/agent/renderer-action-executors';
import { useAgentActionDispatcher } from '../../../apps/cast/renderer/application/agent/use-agent-action-dispatcher';
import {
  answerAgentPermission, denyAllAgentPermissionPrompts, getQueue,
} from '../../../packages/agent-chat/src/permission-queue';

const fixture = vi.hoisted(() => ({
  mediaAssets: [] as Array<{ id: string; src: string }>,
  onRequest: null as null | ((request: AgentActionRequest) => void),
  onCancel: null as null | ((event: { requestId: string }) => void),
  onBatch: null as null | ((event: { batchId: string; phase: 'begin' | 'end' }) => void),
  storeGate: null as Promise<void> | null,
  mutationBatches: [] as Array<string | null>,
  applyPatch: vi.fn(async () => {}),
  respond: vi.fn(async () => {}),
  execute: vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true })),
  setOutput: vi.fn<(id: string, enabled: boolean, canSwitch: () => boolean) => Promise<Readonly<Record<string, boolean>> | null>>(
    async () => ({}),
  ),
  rpc: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
  flush: vi.fn(async () => {}),
  beginBatch: vi.fn(),
  endBatch: vi.fn(),
}));

vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    onAgentActionRequest: (listener: typeof fixture.onRequest) => {
      fixture.onRequest = listener;
      return () => { fixture.onRequest = null; };
    },
    onAgentActionCancelled: (listener: typeof fixture.onCancel) => {
      fixture.onCancel = listener;
      return () => { fixture.onCancel = null; };
    },
    onAgentBatch: (listener: typeof fixture.onBatch) => {
      fixture.onBatch = listener;
      return () => { fixture.onBatch = null; };
    },
    agentRespondAction: fixture.respond,
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/output-channels', () => ({
  setOutputChannelEnabled: fixture.setOutput,
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({
    snapshot: null, beginHistoryBatch: fixture.beginBatch, endHistoryBatch: fixture.endBatch,
    applyPatchLocally: fixture.applyPatch,
    mutateWithResult: async (action: (snapshot: { mediaAssets: Array<{ id: string; src: string }> }) => Promise<{ result: unknown }>, batchId: string | null) => {
      fixture.mutationBatches.push(batchId);
      if (fixture.storeGate) await fixture.storeGate;
      return (await action({ mediaAssets: fixture.mediaAssets })).result;
    },
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useAssetEditor: () => ({
    theme: { hasPendingChanges: true, pushChanges: fixture.flush },
    overlay: { hasPendingChanges: false }, deck: { hasPendingChanges: false }, stage: { hasPendingChanges: false },
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({ useElements: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({ useNavigation: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ usePlayback: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/playback-schedules-context', () => ({ usePlaybackSchedules: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({ useTimers: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({}) }));
vi.mock('../../../apps/cast/renderer/components/layout/panel-split/split-panel', () => ({ usePanelRoute: () => ({}) }));
vi.mock('../../../apps/cast/renderer/features/automation', () => ({ useAutomation: () => ({}), useAutomationRunLookup: () => () => null }));
vi.mock('../../../apps/cast/renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({}) }));
vi.mock('../../../apps/cast/renderer/features/items', () => ({ useLyricEditor: () => ({}) }));
vi.mock('../../../apps/cast/renderer/features/agent', async () =>
  import('../../../packages/agent-chat/src/permission-queue'));
vi.mock('../../../apps/cast/renderer/application/agent/renderer-action-executors', () => ({
  InvalidActionParamsError: class InvalidActionParamsError extends Error {},
  executeRendererAction: fixture.execute,
}));
vi.mock('../../../apps/cast/renderer/application/agent/rpc-invokers', () => ({ invokeRpc: fixture.rpc }));

function request(
  requestId: string,
  overrides: Partial<AgentActionRequest> = {},
): AgentActionRequest {
  return {
    requestId, principal: { kind: 'in-app', threadId: 'thread' }, actionId: 'slide.next',
    params: {}, decision: 'ask', batchId: null, ...overrides,
  };
}

function send(action: AgentActionRequest) {
  act(() => { fixture.onRequest?.(action); });
}

function answer(value: 'allow-once' | 'always-allow' | 'deny') {
  act(() => { answerAgentPermission(getQueue()[0]!.prompt.requestId, value); });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

let unmountDispatcher: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  fixture.mediaAssets = [];
  fixture.storeGate = null;
  fixture.mutationBatches = [];
  unmountDispatcher = renderHook(useAgentActionDispatcher).unmount;
});

afterEach(() => {
  cleanup();
  denyAllAgentPermissionPrompts();
});

describe('agent action dispatcher approvals and queue', () => {
  it('runs an action only after it is allowed, and reports an Always Allow', async () => {
    send(request('once'));
    expect(getQueue()[0]?.prompt).toEqual({
      requestId: 'once', actionId: 'slide.next', params: {}, principal: { kind: 'in-app', threadId: 'thread' },
    });
    expect(fixture.execute).not.toHaveBeenCalled();
    answer('allow-once');
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'once', outcome: 'succeeded', result: { ok: true },
    }));

    send(request('always'));
    answer('always-allow');
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'always', outcome: 'succeeded', result: { ok: true }, alwaysAllow: true,
    }));
  });

  it('keeps an Always Allow when the action itself then fails', async () => {
    fixture.execute.mockRejectedValueOnce(new Error('No slide'));
    send(request('first'));
    answer('always-allow');
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'first', outcome: 'failed', error: 'No slide', alwaysAllow: true,
    }));
  });

  it('never runs an action whose request was cancelled before the answer arrived', async () => {
    send(request('stale'));
    act(() => {
      answerAgentPermission('stale', 'allow-once');
      fixture.onCancel?.({ requestId: 'stale' });
    });
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'stale', outcome: 'cancelled' }));
    expect(fixture.execute).not.toHaveBeenCalled();
  });

  it('removes cancelled queued commands without dispatching them', async () => {
    send(request('first'));
    send(request('cancelled', { decision: 'auto' }));
    act(() => { fixture.onCancel?.({ requestId: 'cancelled' }); });
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'cancelled', outcome: 'cancelled' });
    answer('deny');
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'first', outcome: 'denied', reason: 'user',
    }));
    expect(fixture.execute).not.toHaveBeenCalled();
  });

  it('tells a long look that it was stopped while it runs', async () => {
    const gate = deferred();
    fixture.execute.mockImplementationOnce(async () => { await gate.promise; return { ok: true }; });
    send(request('sheet', { decision: 'auto', actionId: 'slide.renderContactSheet' }));
    await waitFor(() => expect(fixture.execute).toHaveBeenCalled());
    const isStopped = fixture.execute.mock.calls[0]![3] as () => boolean;
    expect(isStopped()).toBe(false);
    act(() => { fixture.onCancel?.({ requestId: 'sheet' }); });
    expect(isStopped()).toBe(true);
    gate.resolve();
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'sheet', outcome: 'cancelled' }));
  });

  it('cancels a mutation waiting on the store and runs the next command', async () => {
    const store = deferred();
    fixture.storeGate = store.promise;
    send(request('queued', { actionId: 'playlist.create', decision: 'auto' }));
    send(request('next', { decision: 'auto' }));
    await waitFor(() => expect(fixture.mutationBatches).toHaveLength(1));
    act(() => { fixture.onCancel?.({ requestId: 'queued' }); });
    await act(async () => { store.resolve(); });
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'next', outcome: 'succeeded', result: { ok: true },
    }));
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'queued', outcome: 'cancelled' });
    expect(fixture.rpc).not.toHaveBeenCalled();
  });

  it('tracks logical batches without holding a global history batch during approval', async () => {
    act(() => { fixture.onBatch?.({ batchId: 'batch', phase: 'begin' }); });
    send(request('edit', { actionId: 'playlist.create', batchId: 'batch' }));
    expect(getQueue()[0]?.prompt.requestId).toBe('edit');
    expect(fixture.beginBatch).not.toHaveBeenCalled();
    expect(fixture.endBatch).not.toHaveBeenCalled();
    answer('allow-once');
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'edit', outcome: 'succeeded', result: null,
    }));
    expect(fixture.mutationBatches).toEqual(['batch']);
    act(() => { fixture.onBatch?.({ batchId: 'batch', phase: 'end' }); });
    send(request('late', { actionId: 'playlist.create', decision: 'auto', batchId: 'batch' }));
    await waitFor(() => expect(fixture.mutationBatches).toEqual(['batch', null]));
  });

  it('writes to the clipboard without flushing or entering the project queue', async () => {
    send(request('clipboard', { actionId: 'clipboard.write', decision: 'auto', params: { text: 'hello' } }));
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'clipboard', outcome: 'succeeded', result: null,
    }));
    expect(fixture.flush).not.toHaveBeenCalled();
    expect(fixture.mutationBatches).toHaveLength(0);
    expect(fixture.rpc).toHaveBeenCalledTimes(1);
  });

  it('switches an output directly after approval', async () => {
    send(request('output', { actionId: 'output.setEnabled', params: { name: 'audience', enabled: false } }));
    answer('allow-once');
    await waitFor(() => expect(fixture.setOutput).toHaveBeenCalledWith('audience', false, expect.any(Function)));
    expect(fixture.flush).not.toHaveBeenCalled();
    expect(fixture.mutationBatches).toHaveLength(0);
  });

  it('cancels an output switch waiting in the channel queue', async () => {
    const channel = deferred();
    fixture.setOutput.mockImplementationOnce(async (_id, _enabled, canSwitch) => {
      await channel.promise;
      return canSwitch() ? { audience: true } : null;
    });
    send(request('output', { actionId: 'output.setEnabled', decision: 'auto', params: { name: 'audience', enabled: true } }));
    act(() => { fixture.onCancel?.({ requestId: 'output' }); });
    await act(async () => { channel.resolve(); });
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'output', outcome: 'cancelled' }));
    expect(getQueue()).toHaveLength(0);
    expect(fixture.setOutput).toHaveBeenCalledTimes(1);
  });

  it('applies derivative patches locally without returning rows to the agent', async () => {
    const patch = { version: 1, upserts: {}, deletes: {} };
    fixture.rpc.mockResolvedValueOnce({ assetId: 'asset', status: 'ready', patch });
    send(request('derivative', { actionId: 'media.ensureDerivative', decision: 'auto', params: { assetId: 'asset' } }));
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'derivative', outcome: 'succeeded', result: { assetId: 'asset', status: 'ready' },
    }));
    expect(fixture.applyPatch).toHaveBeenCalledWith(patch);
  });

  it('cancels pending and queued requests on unmount without opening another prompt', async () => {
    const flush = deferred();
    fixture.flush.mockImplementationOnce(() => flush.promise);
    send(request('pending', { actionId: 'cue.update', decision: 'auto' }));
    send(request('queued', { decision: 'auto' }));
    act(() => { unmountDispatcher(); });
    await act(async () => { flush.resolve(); });
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'pending', outcome: 'cancelled',
    }));
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'queued', outcome: 'cancelled' });
    expect(getQueue()).toHaveLength(0);
    expect(fixture.rpc).not.toHaveBeenCalled();
    expect(fixture.execute).not.toHaveBeenCalled();
  });
});

describe('agent dispatcher boundary failures', () => {
  it('rejects unknown actions and non-object params while accepting omitted params', async () => {
    send(request('unknown', { actionId: 'unknown.action' as AgentActionRequest['actionId'], decision: 'auto' }));
    send(request('bad', { params: [], decision: 'auto' }));
    send(request('empty', { params: null, decision: 'auto' }));
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
      requestId: 'empty', outcome: 'succeeded', result: { ok: true },
    }));
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'unknown', outcome: 'denied', reason: 'unknown-action' });
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'bad', outcome: 'denied', reason: 'invalid-params' });
    expect(fixture.execute).toHaveBeenCalledWith('slide.next', {}, expect.any(Object), expect.any(Function));
  });

  it('reports invalid renderer params, RPC failures, and unknown media before continuing', async () => {
    fixture.execute.mockRejectedValueOnce(new InvalidActionParamsError('Invalid index'));
    send(request('renderer', { decision: 'auto' }));
    send(request('missing', { actionId: 'playlist.create', decision: 'auto', params: { type: 'image', assetId: 'missing' } }));
    fixture.rpc.mockRejectedValueOnce(new Error('RPC unavailable'));
    send(request('rpc', { actionId: 'playlist.create', decision: 'auto', params: { name: 'A' } }));
    send(request('next', { decision: 'auto' }));
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'next', outcome: 'succeeded', result: { ok: true } }));
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'renderer', outcome: 'denied', reason: 'invalid-params' });
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'missing', outcome: 'failed', error: 'Unknown media asset: missing' });
    expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'rpc', outcome: 'failed', error: 'RPC unavailable' });
    expect(fixture.rpc).toHaveBeenCalledTimes(1);
  });

  it('honours cancellation arriving before the request and drains after a response delivery failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      act(() => { fixture.onCancel?.({ requestId: 'early' }); });
      fixture.respond.mockRejectedValueOnce(new Error('Disconnected'));
      send(request('early', { decision: 'auto' }));
      send(request('later', { decision: 'auto' }));
      await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({
        requestId: 'later', outcome: 'succeeded', result: { ok: true },
      }));
      expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'early', outcome: 'cancelled' });
      expect(fixture.execute).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it('resolves a selected media asset against the current mutation snapshot', async () => {
    fixture.mediaAssets = [{ id: 'first', src: 'cast-media:shared' }, { id: 'selected', src: 'cast-media:shared' }];
    send(request('background', {
      actionId: 'slide.updateBackground', decision: 'auto',
      params: { slideId: 'slide', background: { type: 'image', assetId: 'selected', fit: 'cover' } },
    }));
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'background', outcome: 'succeeded', result: null }));
    expect(fixture.rpc).toHaveBeenCalledWith(expect.any(Object), 'updateSlideBackground', [{
      slideId: 'slide', background: { type: 'image', src: 'cast-media:shared', mediaAssetId: 'selected', fit: 'cover' },
    }]);
  });

  it('resolves item RPCs and drops trailing optional arguments', async () => {
    send(request('rename', { actionId: 'item.rename', decision: 'auto', params: { ref: { type: 'lyric', id: 'l1' }, title: 'New' } }));
    send(request('add', { actionId: 'playlist.addItem', decision: 'auto', params: { playlistId: 'p1', itemRef: { type: 'lyric', id: 'l1' } } }));
    await waitFor(() => expect(fixture.respond).toHaveBeenCalledWith({ requestId: 'add', outcome: 'succeeded', result: null }));
    expect(fixture.rpc).toHaveBeenNthCalledWith(1, expect.any(Object), 'renameLyric', ['l1', 'New']);
    expect(fixture.rpc).toHaveBeenNthCalledWith(2, expect.any(Object), 'addItemToPlaylist', ['p1', { type: 'lyric', id: 'l1' }]);
  });
});
