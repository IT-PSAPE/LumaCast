// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NDI_AUDIO_TRANSPORT_VERSION, NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE } from '@lumacast/protocol';

const bridge = vi.hoisted(() => ({ requestNdiAudioTransport: vi.fn(), sendNdiAudio: vi.fn(), report: vi.fn() }));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: bridge, reportCastError: bridge.report }));

class Node {
  connect = vi.fn();
  disconnect = vi.fn();
}
class Gain extends Node {
  static failMonitor = false;
  gain = { value: 1 };
  constructor(_context: unknown, options: { gain: number }) {
    super();
    if (Gain.failMonitor && options.gain === 0) throw new Error('monitor unavailable');
  }
}
class Worklet extends Node {
  static latest: Worklet;
  port = { postMessage: vi.fn(), onmessage: null as null | ((event: { data: unknown }) => void) };
  constructor() { super(); Worklet.latest = this; }
  emit(data: unknown) { this.port.onmessage?.({ data }); }
}
class Context extends EventTarget {
  static instances: Context[] = [];
  static failModule = false;
  static failSource = false;
  static bound = new WeakSet<HTMLMediaElement>();
  state = 'running';
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => { if (Context.failModule) throw new Error('worklet unavailable'); }) };
  source = new Node();
  createMediaElementSource = vi.fn((element: HTMLMediaElement) => {
    if (Context.failSource) throw new Error('source unavailable');
    if (Context.bound.has(element)) throw new DOMException('Element already has a source', 'InvalidStateError');
    Context.bound.add(element);
    return this.source;
  });
  createMediaStreamDestination = vi.fn(() => ({ stream: { getTracks: () => [{ stop: vi.fn() }] } }));
  close = vi.fn(async () => { this.state = 'closed'; this.dispatchEvent(new Event('statechange')); });
  resume = vi.fn(async () => { this.state = 'running'; });
  constructor() { super(); Context.instances.push(this); }
}

function port() { return { close: vi.fn() }; }
function announce(ports: ReturnType<typeof port>[], origin = window.location.origin, source: Window | null = window, name = 'audience') {
  const event = new MessageEvent('message');
  Object.defineProperties(event, {
    source: { value: source }, origin: { value: origin }, ports: { value: ports },
    data: { value: { type: NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, version: NDI_AUDIO_TRANSPORT_VERSION, name } },
  });
  window.dispatchEvent(event);
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  bridge.requestNdiAudioTransport.mockReset();
  bridge.sendNdiAudio.mockReset();
  bridge.report.mockReset();
  Context.instances = [];
  Context.failModule = false;
  Context.failSource = false;
  Context.bound = new WeakSet();
  Gain.failMonitor = false;
  const OriginalURL = URL;
  vi.stubGlobal('URL', class extends OriginalURL {
    static createObjectURL() { return 'blob:test-worklet'; }
    static revokeObjectURL() {}
  });
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('AudioWorkletNode', Worklet);
  vi.stubGlobal('GainNode', Gain);
  vi.stubGlobal('AnalyserNode', Node);
});
afterEach(() => {
  for (const context of Context.instances) if (context.state !== 'closed') void context.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NDI audio capture lifecycle', () => {
  it('retries startup after a worklet failure and keeps local monitoring independent of capture', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    Context.failModule = true;
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    expect(Context.instances[0]?.close).toHaveBeenCalledOnce();
    expect(audio.getActiveNdiAudioContext()).toBeNull();
    Context.failModule = false;
    const ready = vi.fn();
    const element = document.createElement('video');
    const first = audio.retainNdiAudioElement(element, { onCaptureConnected: ready });
    const second = audio.retainNdiAudioElement(element, { monitorEnabled: true });
    const feed = await audio.openProgramAudioFeed();
    expect(feed).not.toBeNull();
    expect(Context.instances).toHaveLength(2);
    expect(Context.instances[1]?.createMediaElementSource).toHaveBeenCalledOnce();
    expect(first.isCaptureConnected()).toBe(true);
    expect(second.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    first.setMonitorEnabled(true);
    second.setMonitorEnabled(false);
    first.release();
    expect(Context.instances[1]?.source.disconnect).not.toHaveBeenCalled();
    second.release();
    second.release();
    expect(Context.instances[1]?.source.disconnect).toHaveBeenCalledOnce();
    feed?.close();
    expect(log).toHaveBeenCalledWith('[ndi-audio-capture] addModule failed:', expect.any(Error));
  });

  it('does not connect a released lease or report a failed source as ready', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    Context.failSource = true;
    const ready = vi.fn();
    const removed = audio.retainNdiAudioElement(document.createElement('audio'), { onCaptureConnected: ready });
    removed.release();
    const element = document.createElement('audio');
    const failed = audio.retainNdiAudioElement(element, { onCaptureConnected: ready });
    await audio.openProgramAudioFeed();
    expect(failed.isCaptureConnected()).toBe(false);
    expect(ready).not.toHaveBeenCalled();
    Context.failSource = false;
    const retry = audio.retainNdiAudioElement(element);
    (await audio.openProgramAudioFeed())?.close();
    expect(failed.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    retry.release();
    failed.release();
  });

  it('rejects untrusted ports, retries failed handshakes and falls back only for enabled outputs', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    audio.setNdiAudioEnabledOutputs(new Set(['audience']));
    const early = port();
    announce([early]);
    const feed = await audio.openProgramAudioFeed();
    const worklet = Worklet.latest;
    const attach = worklet.port.postMessage.mock.calls.find(([message]) => message.type === 'attach-transport')?.[0];
    expect(attach?.port).toBe(early);
    const foreign = port();
    const extra = port();
    announce([foreign], 'https://untrusted.invalid');
    announce([extra, port()]);
    expect(foreign.close).toHaveBeenCalledOnce();
    expect(extra.close).toHaveBeenCalledOnce();
    const disabled = port();
    announce([disabled], window.location.origin, window, 'stage');
    expect(disabled.close).toHaveBeenCalledOnce();
    worklet.emit({ type: 'transport-fallback', name: 'audience', id: attach.id });
    vi.advanceTimersByTime(1000);
    expect(bridge.requestNdiAudioTransport).toHaveBeenCalledTimes(2);
    const replacement = port();
    announce([replacement]);
    const next = worklet.port.postMessage.mock.lastCall?.[0];
    expect(next.id).not.toBe(attach.id);
    worklet.emit({ type: 'transport-ready', name: 'audience', id: next.id });
    const samples = { type: 'fallback-audio', names: ['audience', 'stage'], samples: new ArrayBuffer(8), sampleRate: 48000, channels: 2, samplesPerChannel: 1 };
    worklet.emit(samples);
    expect(bridge.sendNdiAudio).not.toHaveBeenCalled();
    audio.setNdiAudioEnabledOutputs(new Set());
    audio.setNdiAudioEnabledOutputs(new Set(['audience']));
    worklet.emit(samples);
    expect(bridge.sendNdiAudio).toHaveBeenCalledOnce();
    expect(bridge.sendNdiAudio).toHaveBeenCalledWith('audience', expect.any(Float32Array), 48000, 2, 1);
    vi.advanceTimersByTime(1000);
    expect(bridge.requestNdiAudioTransport).toHaveBeenCalledTimes(4);
    audio.setNdiAudioEnabledOutputs(new Set());
    feed?.close();
  });

  it('leaves the ports of other features alone', async () => {
    await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const stream = port();
    window.dispatchEvent(new MessageEvent('message', {
      data: { source: 'lumastream-main', type: 'ndi-media-port', sessionId: 'camera' },
      source: window, origin: window.location.origin, ports: [stream as never],
    }));
    expect(stream.close).not.toHaveBeenCalled();
  });

  it('closes a port the worklet cannot accept and retries only while the output stays enabled', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const feed = await audio.openProgramAudioFeed();
    audio.setNdiAudioEnabledOutputs(new Set(['stage']));
    const failed = port();
    Worklet.latest.port.postMessage.mockImplementationOnce(() => { throw new DOMException('Port detached', 'DataCloneError'); });
    announce([failed], window.location.origin, window, 'stage');
    expect(failed.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(bridge.requestNdiAudioTransport).toHaveBeenCalledTimes(2);
    audio.setNdiAudioEnabledOutputs(new Set());
    vi.advanceTimersByTime(2000);
    expect(bridge.requestNdiAudioTransport).toHaveBeenCalledTimes(2);
    feed?.close();
  });

  it('recovers an unbound element after device loss and isolates failing listeners during teardown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    Context.failSource = true;
    const lease = audio.retainNdiAudioElement(document.createElement('video'), {
      onCaptureDisconnected: () => { throw new Error('listener removed'); },
    });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    await Context.instances[0]!.close();
    Context.failSource = false;
    const first = await audio.openProgramAudioFeed(() => { throw new Error('panel closed'); });
    const unavailable = vi.fn();
    const second = await audio.openProgramAudioFeed(unavailable);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(lease.isCaptureConnected()).toBe(true);
    await Context.instances[1]!.close();
    expect(unavailable).toHaveBeenCalledOnce();
    expect(lease.isCaptureConnected()).toBe(false);
    expect(audio.getActiveNdiAudioContext()).toBeNull();
    lease.release();
  });

  it('keeps capture available when both local routes fail and reconnects the monitor on retry', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const feed = await audio.openProgramAudioFeed();
    const { source } = Context.instances[0]!;
    const fail = () => { throw new Error('local device unavailable'); };
    source.connect.mockImplementationOnce(fail).mockImplementationOnce(fail);
    let confirm!: () => void;
    const connected = new Promise<void>(resolve => { confirm = resolve; });
    const lease = audio.retainNdiAudioElement(document.createElement('audio'), { monitorEnabled: true, onCaptureConnected: confirm });
    await connected;
    expect(log).toHaveBeenCalledWith('[ndi-audio-capture] speaker monitor connect failed:', expect.any(Error));
    expect(log).toHaveBeenCalledWith('[ndi-audio-capture] local audio fallback update failed:', expect.any(Error));
    expect(lease.isCaptureConnected()).toBe(true);
    const retry = await audio.openProgramAudioFeed();
    expect(retry).not.toBeNull();
    expect(source.connect).toHaveBeenLastCalledWith(expect.any(Gain));
    expect(bridge.report).toHaveBeenCalledOnce();
    lease.release();
    feed?.close();
    retry?.close();
  });

  it.each(['visibility', 'audio', 'video'])('retries a recovered monitor on %s playback without a Stream feed', async (trigger) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    vi.stubGlobal('AudioContext', class extends Context {
      constructor() {
        super();
        this.source.connect.mockImplementation((target: unknown) => {
          if (target === this.destination) throw new Error('speakers unavailable');
        });
      }
    });
    Gain.failMonitor = true;
    let confirm!: () => void;
    const reported = new Promise<void>(resolve => { confirm = resolve; });
    bridge.report.mockImplementationOnce(confirm);
    const element = document.createElement(trigger === 'audio' ? 'audio' : 'video');
    const lease = trigger === 'visibility' ? audio.retainNdiAudioElement(element, { monitorEnabled: true }) : null;
    if (!lease) audio.addNdiAudioElement(element);
    await reported;
    await Promise.resolve();
    const context = Context.instances[0]!;
    expect(context.source.connect).toHaveBeenCalledWith(context.destination);
    lease?.setMonitorEnabled(false);
    context.source.connect.mockClear();
    Gain.failMonitor = false;
    if (lease) lease.setMonitorEnabled(true);
    else element.dispatchEvent(new Event('play'));
    expect(context.source.connect).toHaveBeenCalledExactlyOnceWith(expect.any(Gain));
    expect(context.createMediaStreamDestination).not.toHaveBeenCalled();
    if (lease) {
      expect(lease.isCaptureConnected()).toBe(true);
      lease.release();
    } else {
      audio.removeNdiAudioElement(element);
    }
    element.dispatchEvent(new Event('play'));
    expect(context.source.connect).toHaveBeenCalledOnce();
  });

  it('does not bind a previously used element again after releasing its legacy lease', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const element = document.createElement('video');
    audio.addNdiAudioElement(element);
    audio.addNdiAudioElement(element);
    await audio.openProgramAudioFeed();
    expect(Context.instances[0]?.createMediaElementSource).toHaveBeenCalledOnce();
    audio.removeNdiAudioElement(element);
    audio.removeNdiAudioElement(element);
    Context.instances[0]!.state = 'closed';
    const feed = await audio.openProgramAudioFeed();
    expect(Context.instances).toHaveLength(2);
    expect(audio.getActiveNdiAudioContext()?.ctx).toBe(Context.instances[1]);
    audio.addNdiAudioElement(element);
    (await audio.openProgramAudioFeed())?.close();
    expect(Context.instances[1]?.createMediaElementSource).not.toHaveBeenCalled();
    expect(bridge.report).toHaveBeenCalledWith('Audio capture', expect.objectContaining({ message: expect.stringMatching(/reload/i) }));
    const fresh = document.createElement('video');
    audio.addNdiAudioElement(fresh);
    (await audio.openProgramAudioFeed())?.close();
    expect(Context.instances[1]?.createMediaElementSource).toHaveBeenCalledOnce();
    audio.removeNdiAudioElement(fresh);
    audio.removeNdiAudioElement(element);
    feed?.close();
  });

  it('reports a closed device and invalidates leases without rebinding existing elements', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const ready = vi.fn();
    const disconnected = vi.fn();
    const lease = audio.retainNdiAudioElement(document.createElement('video'), { onCaptureConnected: ready, onCaptureDisconnected: disconnected });
    (await audio.openProgramAudioFeed())?.close();
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledTimes(1);
    await Context.instances[0]!.close();
    expect(lease.isCaptureConnected()).toBe(false);
    expect(disconnected).toHaveBeenCalledOnce();
    expect(bridge.report).toHaveBeenCalledOnce();
    const feed = await audio.openProgramAudioFeed();
    expect(feed).toBeNull();
    expect(Context.instances[1]?.createMediaElementSource).not.toHaveBeenCalled();
    expect(lease.isCaptureConnected()).toBe(false);
    expect(ready).toHaveBeenCalledTimes(1);
    expect(bridge.report).toHaveBeenCalledOnce();
    lease.release();
    feed?.close();
  });

  it('keeps Stream audio unavailable until the lost source is replaced', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const old = audio.retainNdiAudioElement(document.createElement('audio'));
    const initial = await audio.openProgramAudioFeed();
    expect(initial).not.toBeNull();
    await Context.instances[0]!.close();
    initial?.close();
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    const ready = vi.fn();
    const replacement = audio.retainNdiAudioElement(document.createElement('audio'), { onCaptureConnected: ready });
    await Promise.resolve();
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    expect(replacement.isCaptureConnected()).toBe(true);
    old.release();
    const recovered = await audio.openProgramAudioFeed();
    expect(recovered).not.toBeNull();
    replacement.release();
    recovered?.close();
  });

  it('reports a closed device while a program feed is in use', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const feed = await audio.openProgramAudioFeed();
    await Context.instances[0]!.close();
    expect(bridge.report).toHaveBeenCalledOnce();
    feed?.close();
    feed?.close();
  });

  it('invalidates a live program feed when a newly retained source cannot connect', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    let invalidated!: () => void;
    const lost = new Promise<void>((resolve) => { invalidated = resolve; });
    const unavailable = vi.fn(invalidated);
    const feed = await audio.openProgramAudioFeed(unavailable);
    expect(feed).not.toBeNull();
    Context.failSource = true;
    const lease = audio.retainNdiAudioElement(document.createElement('audio'));
    await lost;
    expect(unavailable).toHaveBeenCalledOnce();
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    Context.failSource = false;
    const retry = await audio.openProgramAudioFeed();
    expect(retry).not.toBeNull();
    expect(lease.isCaptureConnected()).toBe(true);
    expect(unavailable).toHaveBeenCalledOnce();
    lease.release();
    feed?.close();
    retry?.close();
  });

  it('keeps program audio live while reporting a failed local monitor separately', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const invalidated = vi.fn();
    const feed = await audio.openProgramAudioFeed(invalidated);
    Gain.failMonitor = true;
    const element = document.createElement('video');
    element.muted = true;
    const lease = audio.retainNdiAudioElement(element, { onCaptureConnected: () => { element.muted = false; } });
    const current = await audio.openProgramAudioFeed();
    expect(current).not.toBeNull();
    expect(invalidated).not.toHaveBeenCalled();
    expect(bridge.report).toHaveBeenCalledWith('Audio monitoring', expect.any(Error));
    expect(lease.isCaptureConnected()).toBe(true);
    expect(element.muted).toBe(false);
    const { source, destination } = Context.instances[0]!;
    expect(source.connect).not.toHaveBeenCalledWith(destination);
    lease.setMonitorEnabled(true);
    expect(source.connect).toHaveBeenCalledWith(destination);
    const second = audio.retainNdiAudioElement(element, { monitorEnabled: true });
    expect(second.isCaptureConnected()).toBe(true);
    lease.setMonitorEnabled(false);
    expect(source.disconnect).not.toHaveBeenCalled();
    second.release();
    expect(source.disconnect).toHaveBeenCalledExactlyOnceWith(destination);
    expect(lease.isCaptureConnected()).toBe(true);
    Gain.failMonitor = false;
    const retry = await audio.openProgramAudioFeed();
    expect(retry).not.toBeNull();
    expect(lease.isCaptureConnected()).toBe(true);
    lease.release();
    feed?.close();
    current?.close();
    retry?.close();
  });

  it('restores fallback monitoring when Program becomes visible during suspension', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    Gain.failMonitor = true;
    const lease = audio.retainNdiAudioElement(document.createElement('video'), { monitorEnabled: true });
    const feed = await audio.openProgramAudioFeed();
    const context = Context.instances[0]!;
    lease.setMonitorEnabled(false);
    expect(context.source.disconnect).toHaveBeenCalledWith(context.destination);
    context.source.connect.mockClear();
    context.state = 'suspended';
    context.dispatchEvent(new Event('statechange'));
    lease.setMonitorEnabled(true);
    expect(lease.isCaptureConnected()).toBe(false);
    context.state = 'running';
    context.dispatchEvent(new Event('statechange'));
    expect(context.source.connect).toHaveBeenCalledExactlyOnceWith(context.destination);
    expect(lease.isCaptureConnected()).toBe(true);
    lease.release();
    feed?.close();
  });

  it('invalidates active program feeds when the device suspends or closes', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const unavailable = vi.fn();
    const first = await audio.openProgramAudioFeed(unavailable);
    const context = Context.instances[0]!;
    context.state = 'suspended';
    context.dispatchEvent(new Event('statechange'));
    expect(unavailable).toHaveBeenCalledOnce();
    context.state = 'running';
    context.dispatchEvent(new Event('statechange'));
    const second = await audio.openProgramAudioFeed(unavailable);
    expect(second).not.toBeNull();
    await context.close();
    expect(unavailable).toHaveBeenCalledTimes(2);
    first?.close();
    second?.close();
  });

  it('retries a retained element when NDI is enabled after startup failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    Context.failModule = true;
    let resolveReady!: () => void;
    const connected = new Promise<void>((resolve) => { resolveReady = resolve; });
    const ready = vi.fn(resolveReady);
    const lease = audio.retainNdiAudioElement(document.createElement('audio'), { onCaptureConnected: ready });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    Context.failModule = false;
    audio.setNdiAudioEnabledOutputs(new Set(['audience']));
    await connected;
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    expect(bridge.requestNdiAudioTransport).toHaveBeenCalledWith('audience');
    lease.release();
    audio.setNdiAudioEnabledOutputs(new Set());
  });

  it('surfaces an actionable failure when enabling NDI cannot recover capture', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    Context.failModule = true;
    const lease = audio.retainNdiAudioElement(document.createElement('audio'));
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    let reported!: () => void;
    const failure = new Promise<void>((resolve) => { reported = resolve; });
    bridge.report.mockImplementationOnce(reported);
    audio.setNdiAudioEnabledOutputs(new Set(['audience']));
    await failure;
    expect(bridge.report).toHaveBeenCalledWith('NDI audio capture', expect.objectContaining({ message: expect.stringMatching(/device.*off and on/i) }));
    expect(lease.isCaptureConnected()).toBe(false);
    lease.release();
    audio.setNdiAudioEnabledOutputs(new Set());
  });

  it('does not initialize an idle audio device just because NDI is enabled', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    audio.setNdiAudioEnabledOutputs(new Set(['audience']));
    expect(Context.instances).toHaveLength(0);
    audio.setNdiAudioEnabledOutputs(new Set());
  });

  it('keeps a suspended device unavailable until it resumes and reports a rejected resume', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    (await audio.openProgramAudioFeed())?.close();
    const context = Context.instances[0]!;
    context.state = 'suspended';
    context.resume.mockRejectedValue(new Error('device unavailable'));
    const ready = vi.fn();
    const disconnected = vi.fn();
    const lease = audio.retainNdiAudioElement(document.createElement('audio'), { onCaptureConnected: ready, onCaptureDisconnected: disconnected });
    audio.setNdiAudioEnabledOutputs(new Set(['audience']));
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    expect(lease.isCaptureConnected()).toBe(false);
    expect(ready).not.toHaveBeenCalled();
    expect(bridge.report).toHaveBeenCalled();
    context.state = 'running';
    context.dispatchEvent(new Event('statechange'));
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    const feed = await audio.openProgramAudioFeed();
    expect(feed).not.toBeNull();
    context.state = 'suspended';
    context.dispatchEvent(new Event('statechange'));
    expect(lease.isCaptureConnected()).toBe(false);
    expect(disconnected).toHaveBeenCalledOnce();
    lease.release();
    feed?.close();
    audio.setNdiAudioEnabledOutputs(new Set());
  });

  it('retries a pending browser suspension on user interaction without duplicating readiness', async () => {
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    (await audio.openProgramAudioFeed())?.close();
    const context = Context.instances[0]!;
    context.state = 'suspended';
    context.dispatchEvent(new Event('statechange'));
    let finish!: () => void;
    context.resume.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    context.resume.mockImplementationOnce(async () => {
      context.state = 'running';
      context.dispatchEvent(new Event('statechange'));
    });
    const ready = vi.fn();
    const lease = audio.retainNdiAudioElement(document.createElement('audio'), { onCaptureConnected: ready });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    expect(context.resume).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('pointerdown'));
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    finish();
    await Promise.resolve();
    window.dispatchEvent(new Event('keydown'));
    expect(context.resume).toHaveBeenCalledTimes(2);
    lease.release();
  });

  it('returns no program feed after a device failure and allows a later attempt', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    (await audio.openProgramAudioFeed())?.close();
    Context.instances[0]!.createMediaStreamDestination.mockImplementationOnce(() => { throw new Error('device unavailable'); });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    const retry = await audio.openProgramAudioFeed();
    expect(retry).not.toBeNull();
    retry?.close();
  });

  it('retries a failed context or graph startup and preserves the speaker fallback', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('no audio device'); } });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    vi.stubGlobal('AudioContext', Context);
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementationOnce(() => { throw new Error('blob unavailable'); });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    expect(Context.instances[0]?.close).toHaveBeenCalledOnce();
    createUrl.mockRestore();
    vi.stubGlobal('AudioWorkletNode', class { constructor() { throw new Error('no worklet node'); } });
    await expect(audio.openProgramAudioFeed()).resolves.toBeNull();
    expect(Context.instances[1]?.close).toHaveBeenCalledOnce();
    vi.stubGlobal('AudioWorkletNode', Worklet);
    Gain.failMonitor = true;
    const ready = vi.fn();
    const element = document.createElement('audio');
    const lease = audio.retainNdiAudioElement(element, { onCaptureConnected: ready, monitorEnabled: true });
    const feed = await audio.openProgramAudioFeed();
    const context = Context.instances[2]!;
    expect(context.source.connect).toHaveBeenCalledWith(context.destination);
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    Gain.failMonitor = false;
    const retry = audio.retainNdiAudioElement(element, { monitorEnabled: true });
    (await audio.openProgramAudioFeed())?.close();
    expect(context.source.disconnect).toHaveBeenCalledWith(context.destination);
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    lease.release();
    retry.release();
    feed?.close();
  });

  it('retries a failed capture connection and isolates a failing ready callback', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
    const feed = await audio.openProgramAudioFeed();
    const context = Context.instances[0]!;
    context.state = 'suspended';
    let failed!: () => void;
    const failure = new Promise<void>((resolve) => { failed = resolve; });
    context.source.connect.mockImplementationOnce(() => {}).mockImplementationOnce(() => { failed(); throw new Error('capture offline'); });
    const element = document.createElement('audio');
    const ready = vi.fn(() => { throw new Error('callback failed'); });
    const lease = audio.retainNdiAudioElement(element, { onCaptureConnected: ready });
    await failure;
    expect(lease.isCaptureConnected()).toBe(false);
    const retry = await audio.openProgramAudioFeed();
    expect(retry).not.toBeNull();
    expect(lease.isCaptureConnected()).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    expect(context.resume).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('[ndi-audio-capture] capture-ready callback failed:', expect.any(Error));
    lease.release();
    retry?.close();
    feed?.close();
  });
});
