import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NdiService, type NdiHostCommand } from '@lumacast/engine';
import { createDefaultNdiOutputConfigs, type NdiOutputName } from '@lumacast/protocol';

class FakeChild extends EventEmitter {
  postMessage = vi.fn();
  kill = vi.fn();
  stdout = null;
  stderr = null;
}

const children: FakeChild[] = [];
vi.mock('electron', () => ({
  MessageChannelMain: class {},
  utilityProcess: { fork: vi.fn(() => { const child = new FakeChild(); children.push(child); return child; }) },
}));

import { NdiServiceProxy } from '../../../apps/cast/main/ndi/ndi-service-proxy';
import { deriveNdiOutputStatus, ndiOutputStatusFromKey, ndiOutputStatusKey, ndiOutputStatusLabel } from '../../../apps/cast/renderer/utils/ndi-output-status';

const configs = { audience: { name: 'Audience' }, stage: { name: 'Stage' } } as never;
const sent = (child: FakeChild) => child.postMessage.mock.calls.map(([cmd]) => cmd);

function createProxy() {
  return new NdiServiceProxy({ outputConfigs: configs, onOutputConfigsChanged: vi.fn(), hostModulePath: '/host.js' });
}

describe('NDI host restart', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    children.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('forks a new host after an unexpected exit and replays configs and enabled outputs', () => {
    const proxy = createProxy();
    proxy.setOutputEnabled('audience', true);
    children[0].emit('exit', 1);

    expect(() => proxy.setOutputEnabled('stage', true)).not.toThrow();
    expect(() => proxy.updateOutputConfig('stage', { name: 'Renamed' } as never)).not.toThrow();
    expect(proxy.createFrameTransport('audience')).toBeNull();
    vi.advanceTimersByTime(1000);

    expect(children).toHaveLength(2);
    expect(sent(children[1])[0]).toMatchObject({ type: 'init', outputConfigs: { stage: { name: 'Renamed' } } });
    expect(sent(children[1])).toEqual(expect.arrayContaining([
      { type: 'setOutputEnabled', name: 'audience', enabled: true },
      { type: 'setOutputEnabled', name: 'stage', enabled: true },
    ]));
  });

  it.each([
    ['stage', 'audience', false, 'Foo (Audience)'],
    ['stage', 'audience', true, 'Foo (Audience)'],
    ['audience', 'stage', false, 'Foo (Stage)'],
    ['audience', 'stage', true, 'Foo (Stage)'],
  ] as const)('restores %s then %s after a crash, with base disabled=%s', (first, second, baseDisabled, secondName) => {
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    const outputConfigs = createDefaultNdiOutputConfigs();
    outputConfigs.audience.senderName = 'Foo';
    outputConfigs.stage.senderName = 'Foo';
    const proxy = new NdiServiceProxy({ outputConfigs, onOutputConfigsChanged: vi.fn(), hostModulePath: '/host.js' });
    const makeService = (hints?: Extract<NdiHostCommand, { type: 'init' }>['senderNameHints']) => new NdiService({
      outputConfigs, senderNameHints: hints, onOutputConfigsChanged: vi.fn(),
      moduleLoader: () => ({ initializeSender: vi.fn(), destroySender: vi.fn(), sendRgbaFrame: vi.fn() }),
    });
    const original = makeService();
    let restarted: NdiService | undefined;
    try {
      for (const name of [first, second]) {
        proxy.setOutputEnabled(name, true);
        original.setOutputEnabled(name, true);
      }
      if (baseDisabled) {
        proxy.setOutputEnabled(first, false);
        original.setOutputEnabled(first, false);
      }
      const names = original.getSenderNameHints();
      children[0].emit('message', {
        type: 'diagnosticsChanged', diagnostics: original.getDiagnostics(), senderNameHints: names,
      });
      children[0].emit('exit', 1);
      vi.advanceTimersByTime(1000);
      const commands = sent(children[1]) as NdiHostCommand[];
      const init = commands[0];
      expect(init.type).toBe('init');
      if (init.type !== 'init') throw new Error('Missing initialization');
      restarted = makeService(init.senderNameHints);
      for (const cmd of commands) {
        if (cmd.type === 'setOutputEnabled') restarted.setOutputEnabled(cmd.name, cmd.enabled);
      }
      for (const name of ['audience', 'stage'] as NdiOutputName[]) {
        expect(restarted.getDiagnostics().senders[name]?.senderName).toBe(original.getDiagnostics().senders[name]?.senderName);
      }
      expect(restarted.getDiagnostics().senders[second]?.senderName).toBe(secondName);
    } finally {
      original.destroy();
      restarted?.destroy();
      proxy.destroy();
    }
  });

  it('reserves a restored name before enabling a new output requested while the host was down', () => {
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    const outputConfigs = createDefaultNdiOutputConfigs();
    outputConfigs.audience.senderName = 'Foo';
    outputConfigs.stage.senderName = 'Foo';
    const proxy = new NdiServiceProxy({ outputConfigs, onOutputConfigsChanged: vi.fn(), hostModulePath: '/host.js' });
    const makeService = (hints?: Extract<NdiHostCommand, { type: 'init' }>['senderNameHints']) => new NdiService({
      outputConfigs, senderNameHints: hints, onOutputConfigsChanged: vi.fn(),
      moduleLoader: () => ({ initializeSender: vi.fn(), destroySender: vi.fn(), sendRgbaFrame: vi.fn() }),
    });
    const original = makeService();
    let restarted: NdiService | undefined;
    try {
      proxy.setOutputEnabled('stage', true);
      original.setOutputEnabled('stage', true);
      children[0].emit('message', {
        type: 'diagnosticsChanged', diagnostics: original.getDiagnostics(), senderNameHints: original.getSenderNameHints(),
      });
      children[0].emit('exit', 1);
      proxy.setOutputEnabled('audience', true);
      vi.advanceTimersByTime(1000);
      const commands = sent(children[1]) as NdiHostCommand[];
      const init = commands[0];
      if (init.type !== 'init') throw new Error('Missing initialization');
      restarted = makeService(init.senderNameHints);
      for (const cmd of commands) {
        if (cmd.type === 'setOutputEnabled') restarted.setOutputEnabled(cmd.name, cmd.enabled);
      }
      expect(restarted.getDiagnostics().senders.stage?.senderName).toBe('Foo');
      expect(restarted.getDiagnostics().senders.audience?.senderName).toBe('Foo (Audience)');
    } finally {
      original.destroy();
      restarted?.destroy();
      proxy.destroy();
    }
  });

  it('ignores a cached name hint after the requested name changes while the host is down', () => {
    const outputConfigs = createDefaultNdiOutputConfigs();
    const proxy = new NdiServiceProxy({ outputConfigs, onOutputConfigsChanged: vi.fn(), hostModulePath: '/host.js' });
    proxy.setOutputEnabled('stage', true);
    children[0].emit('message', {
      type: 'diagnosticsChanged', diagnostics: proxy.getDiagnostics(),
      senderNameHints: { stage: { requestedName: outputConfigs.stage.senderName, senderName: 'Old name' } },
    });
    children[0].emit('exit', 1);
    proxy.updateOutputConfig('stage', { senderName: 'New name' });
    vi.advanceTimersByTime(1000);
    expect(sent(children[1])[0]).toMatchObject({ type: 'init', senderNameHints: {} });
    proxy.destroy();
  });

  it('does not restart after destroy', () => {
    const proxy = createProxy();
    proxy.destroy();
    children[0].emit('exit', 0);
    vi.advanceTimersByTime(5000);
    expect(children).toHaveLength(1);
  });

  it('does not restart when destroyed while a restart is pending', () => {
    const proxy = createProxy();
    children[0].emit('exit', 1);
    proxy.destroy();
    vi.advanceTimersByTime(5000);
    expect(children).toHaveLength(1);
  });

  it('ignores a stale exit from the previous host', () => {
    createProxy();
    children[0].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    children[0].emit('exit', 1);
    vi.advanceTimersByTime(5000);
    expect(children).toHaveLength(2);
  });

  it('keeps the latest toggle intent when an earlier host acknowledgement arrives', () => {
    const proxy = createProxy();
    const onState = vi.fn();
    proxy.onOutputStateChanged(onState);
    const off = proxy.getOutputState();
    const on = { ...off, audience: true };
    proxy.setOutputEnabled('audience', true);
    proxy.setOutputEnabled('audience', false);
    proxy.setOutputEnabled('stage', true);

    children[0].emit('message', { type: 'outputStateChanged', outputState: on });
    expect(proxy.getOutputState()).toMatchObject({ audience: false, stage: true });
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ audience: false, stage: true }));
    children[0].emit('exit', 1);
    // Messages delivered after exit are stale as well.
    children[0].emit('message', { type: 'outputStateChanged', outputState: on });
    vi.advanceTimersByTime(1000);

    expect(sent(children[1]).filter((cmd) => cmd.type === 'setOutputEnabled')).toEqual([
      { type: 'setOutputEnabled', name: 'stage', enabled: true },
    ]);
    // A restarted host's initial all-off snapshot must not undo replayed intent.
    children[1].emit('message', { type: 'ready', outputState: off, diagnostics: proxy.getDiagnostics() });
    expect(proxy.getOutputState()).toMatchObject({ audience: false, stage: true });
    children[1].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    expect(sent(children[2]).filter((cmd) => cmd.type === 'setOutputEnabled')).toEqual([
      { type: 'setOutputEnabled', name: 'stage', enabled: true },
    ]);
  });

  it('forwards asynchronous host diagnostics while preserving current intent', () => {
    const proxy = createProxy();
    const onDiagnostics = vi.fn();
    proxy.onDiagnosticsChanged(onDiagnostics);
    const oldState = proxy.getOutputState();
    proxy.setOutputEnabled('audience', true);
    const diagnostics = { ...proxy.getDiagnostics(), outputState: oldState, lastError: 'Runtime unavailable' };
    children[0].emit('message', { type: 'diagnosticsChanged', diagnostics });
    expect(onDiagnostics).toHaveBeenLastCalledWith(expect.objectContaining({
      lastError: 'Runtime unavailable', runtimeLoaded: false, outputState: expect.objectContaining({ audience: true }),
    }));
  });

  it('invalidates direct transports on exit and reconnects GPU submissions without a toggle', async () => {
    const proxy = createProxy();
    const onState = vi.fn();
    const onDiagnostics = vi.fn();
    proxy.onOutputStateChanged(onState);
    proxy.onDiagnosticsChanged(onDiagnostics);
    proxy.setOutputEnabled('audience', true);
    const initial = proxy.getDiagnostics();
    const transport = { supported: true, pid: 1 };
    children[0].emit('message', { type: 'ready', outputState: initial.outputState, diagnostics: initial, gpuTransport: transport });
    const frame = proxy.submitGpuFrame('audience', {} as never, 'BGRA', { attemptId: 'first' } as never);
    const rejected = expect(frame).rejects.toThrow('NDI host exited');
    children[0].emit('exit', 1);
    await rejected;
    expect(proxy.getGpuTransport()).toBeNull();
    expect(onDiagnostics).toHaveBeenLastCalledWith(expect.objectContaining({
      hostGeneration: 1, hostRestarting: true, outputState: expect.objectContaining({ audience: true }), lastError: null,
    }));
    const restarting = deriveNdiOutputStatus('audience', proxy.getOutputState(), proxy.getDiagnostics());
    expect(restarting).toMatchObject({ kind: 'unavailable', reason: 'host-restarting' });
    expect(ndiOutputStatusLabel('Audience', restarting)).toBe('Audience restarting');
    expect(ndiOutputStatusFromKey(ndiOutputStatusKey(restarting))).toEqual(restarting);
    expect(deriveNdiOutputStatus('stage', proxy.getOutputState(), proxy.getDiagnostics())).toEqual({ kind: 'off' });

    vi.advanceTimersByTime(1000);
    expect(proxy.getDiagnostics().hostRestarting).toBe(true);
    expect(deriveNdiOutputStatus('audience', proxy.getOutputState(), proxy.getDiagnostics())).toMatchObject({ reason: 'host-restarting' });
    const next = { supported: true, pid: 2 };
    children[1].emit('message', { type: 'ready', outputState: initial.outputState, diagnostics: initial, gpuTransport: next });
    expect(proxy.getGpuTransport()).toEqual(next);
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ audience: true }));
    expect(proxy.getDiagnostics().hostGeneration).toBe(1);
    expect(proxy.getDiagnostics().hostRestarting).toBe(false);
    expect(deriveNdiOutputStatus('audience', proxy.getOutputState(), proxy.getDiagnostics())).toEqual({ kind: 'ready' });
    const resumed = proxy.submitGpuFrame('audience', {} as never, 'BGRA', { attemptId: 'second' } as never);
    expect(sent(children[1]).at(-1)).toMatchObject({ type: 'gpuFrame', telemetry: { attemptId: 'second' } });
    children[1].emit('message', { type: 'frameReleased', release: {
      attemptId: 'second', accepted: true, gpuFrameResult: { frameBytes: 4 },
    } });
    await expect(resumed).resolves.toEqual({ frameBytes: 4 });
  });

  it('rolls back failed dispatches before restart without losing later intent', () => {
    const proxy = createProxy();
    children[0].postMessage.mockImplementationOnce(() => { throw new Error('dispatch failed'); });
    expect(() => proxy.setOutputEnabled('audience', true)).toThrow('dispatch failed');
    expect(proxy.getOutputState().audience).toBe(false);
    expect(proxy.getDiagnostics().outputState.audience).toBe(false);

    // A newer request made during a failed dispatch must survive its rollback.
    children[0].postMessage.mockImplementationOnce(() => {
      proxy.setOutputEnabled('stage', true);
      throw new Error('older dispatch failed');
    });
    expect(() => proxy.setOutputEnabled('stage', true)).toThrow('older dispatch failed');
    expect(proxy.getOutputState()).toMatchObject({ audience: false, stage: true });
    children[0].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    expect(sent(children[1]).filter((cmd) => cmd.type === 'setOutputEnabled')).toEqual([
      { type: 'setOutputEnabled', name: 'stage', enabled: true },
    ]);
  });

  it('gives up after repeated quick exits and reports outputs off', () => {
    const proxy = createProxy();
    const onState = vi.fn();
    const onDiagnostics = vi.fn();
    proxy.onOutputStateChanged(onState);
    proxy.onDiagnosticsChanged(onDiagnostics);
    proxy.setOutputEnabled('audience', true);
    for (let i = 0; i < 3; i++) {
      children[i].emit('exit', 1);
      vi.advanceTimersByTime(1000);
    }

    expect(children).toHaveLength(3);
    expect(Object.values(proxy.getOutputState())).not.toContain(true);
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ audience: false }));
    expect(proxy.getDiagnostics()).toMatchObject({
      hostRestartRequired: true, hostRestarting: false, runtimeLoaded: false, activeSender: null,
      lastError: expect.stringMatching(/restart lumacast/i),
    });
    expect(Object.values(proxy.getDiagnostics().senders).every((sender) => sender === null)).toBe(true);
    expect(onDiagnostics).toHaveBeenLastCalledWith(proxy.getDiagnostics());
    expect(() => proxy.updateOutputConfig('stage', {})).toThrow('NDI host is unavailable');
    expect(proxy.setOutputEnabled('audience', true).audience).toBe(false);
    expect(onDiagnostics).toHaveBeenCalledTimes(4);
    expect(onDiagnostics).toHaveBeenLastCalledWith(expect.objectContaining({ hostRestartRequired: true }));
  });
});
