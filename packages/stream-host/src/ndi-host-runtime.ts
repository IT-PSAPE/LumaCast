import {
  NDI_MAX_RECEIVE_IN_FLIGHT, NDI_MAX_RECEIVERS, NDI_MAX_SEND_IN_FLIGHT, type NdiProgramFrame, type NdiReceiveBandwidth, type NdiReceivePortMessage, type NdiReceivePortReply,
  type NdiSendPortMessage, type NdiSendPortReply, type NdiSendSettings,
} from '@lumacast/stream-model';
import type { NdiReceivedFrame } from '@lumacast/ndi-native';
import type { NdiHostCommand } from './ndi-host-protocol';

// Keep native receive polls nonblocking and wait between empty ones, so
// offline sources don't occupy the addon worker pool.
const MAX_RECEIVE_WAIT_MS = 0;
const ACTIVE_POLL_MS = 3;
const IDLE_POLL_MS = 16;
const IDLE_AFTER_MS = 1_000;
const RECEIVER_CHECK_MS = 250;
/** What the addon reports when a sender goes away. The receiver reconnects by itself when it returns. */
const CONNECTION_LOST = 'NDI receiver lost its connection to the source.';
const MAX_RENDER_AUDIO_CHANNELS = 16;
const MAX_RENDER_AUDIO_SAMPLES_PER_CHANNEL = 192_000;
const MAX_RENDER_AUDIO_SAMPLE_RATE = 192_000;

/** The parts of Electron's MessagePortMain used here. */
export interface NdiMediaPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
}
interface ReceiverSession { port: NdiMediaPort; bandwidth: NdiReceiveBandwidth }
interface SenderSession { port: NdiMediaPort; video: Promise<void>; queued: number; receivers?: ReturnType<typeof setInterval> }

export type NdiNativeApi = Pick<
  typeof import('@lumacast/ndi-native'),
  | 'discoverSources'
  | 'createReceiver'
  | 'receiveFrame'
  | 'destroyReceiver'
  | 'initializeSender'
  | 'sendRgbaFrame'
  | 'sendRgbaFrameAsync'
  | 'sendAudioFrame'
  | 'destroySender'
> & Partial<Pick<typeof import('@lumacast/ndi-native'), 'getDroppedAudioFrames' | 'getSenderConnections'>>;

export function createNdiHostRuntime(loadNative: () => NdiNativeApi) {
  let native: NdiNativeApi | null = null;
  const receivers = new Map<string, ReceiverSession>();
  const senders = new Map<string, SenderSession>();
  const stoppingSenders = new Map<string, Promise<void>>();
  let closing = false;
  let reportedAudioDrops = 0;
  let nextAudioDropReportAt = 0;
  const getNative = () => native ??= loadNative();

  function stopSender(name: string): Promise<void> {
    const stopping = stoppingSenders.get(name);
    if (stopping) return stopping;
    const sender = senders.get(name);
    if (!sender) return Promise.resolve();
    senders.delete(name);
    clearInterval(sender.receivers);
    // Finish the native reader before destroying its sender and buffers.
    const task = (async () => {
      await sender.video;
      sender.port.close();
      getNative().destroySender(name);
    })().finally(() => stoppingSenders.delete(name));
    stoppingSenders.set(name, task);
    return task;
  }

  /** Send pictures in the order they arrive, one native job at a time. */
  function attachSender(settings: NdiSendSettings, port: NdiMediaPort): void {
    const { senderName: name, width, height } = settings;
    const sender: SenderSession = { port, video: Promise.resolve(), queued: 0 };
    senders.set(name, sender);
    const send = async (frame: NdiProgramFrame | undefined) => {
      if (senders.get(name) !== sender) return;
      if (frame?.width !== width || frame.height !== height
        || !(frame.data instanceof Uint8Array) || frame.data.byteLength !== width * height * 4) {
        throw new Error('NDI video frames must be tightly packed at the configured output dimensions.');
      }
      const api = getNative();
      // Older installed addons can still send frames synchronously.
      if (typeof api.sendRgbaFrameAsync === 'function') await api.sendRgbaFrameAsync(name, frame.data, width, height, frame.format);
      else api.sendRgbaFrame(name, frame.data, width, height);
    };
    port.on('message', ({ data }) => {
      const message = data as NdiSendPortMessage | null;
      if (message?.type !== 'video') return;
      if (sender.queued >= NDI_MAX_SEND_IN_FLIGHT) {
        port.postMessage({ type: 'error', message: 'The NDI video sender is busy.' } satisfies NdiSendPortReply);
        return;
      }
      sender.queued += 1;
      sender.video = sender.video.then(() => send(message.frame)).then(
        () => port.postMessage({ type: 'video-sent' } satisfies NdiSendPortReply),
        (error: unknown) => port.postMessage({ type: 'error', message: errorMessage(error) } satisfies NdiSendPortReply),
      ).finally(() => { sender.queued -= 1; });
    });
    port.start();
    let connected: boolean | undefined;
    // An addon or runtime that cannot count its receivers may have some.
    const checkReceivers = () => {
      const now = (getNative().getSenderConnections?.(name, 0) ?? -1) !== 0;
      if (now === connected) return;
      connected = now;
      port.postMessage({ type: 'receivers', connected } satisfies NdiSendPortReply);
    };
    checkReceivers();
    sender.receivers = setInterval(checkReceivers, RECEIVER_CHECK_MS);
  }

  /**
   * Drain the native receiver as fast as it delivers. Its internal queue would
   * otherwise fill and hold every later picture back by the same delay. Audio
   * is forwarded in order. Only the newest picture waits for a slow renderer.
   */
  async function pumpReceiver(id: string, port: NdiMediaPort): Promise<void> {
    let inFlight = 0;
    let newest: NdiReceivedFrame | null = null;
    let lastFrameAt = performance.now();
    // A reloaded window closes its port without stopping the session.
    let listening = true;
    const active = () => listening && receivers.has(id);
    port.on('close', () => { listening = false; });
    const post = (frame: NdiReceivedFrame) => port.postMessage({ type: 'frame', frame } satisfies NdiReceivePortMessage);
    port.on('message', ({ data }) => {
      if ((data as NdiReceivePortReply | null)?.type !== 'video-received') return;
      inFlight = Math.max(0, inFlight - 1);
      if (!newest || !active()) return;
      inFlight += 1;
      post(newest);
      newest = null;
    });
    port.start();
    try {
      while (active()) {
        const frame = await getNative().receiveFrame(id, MAX_RECEIVE_WAIT_MS).catch((error: unknown) => {
          if (error instanceof Error && error.message === CONNECTION_LOST) return null;
          throw error;
        });
        if (!active()) return;
        if (!frame) {
          const idle = performance.now() - lastFrameAt > IDLE_AFTER_MS;
          await new Promise((resolve) => setTimeout(resolve, idle ? IDLE_POLL_MS : ACTIVE_POLL_MS));
          continue;
        }
        lastFrameAt = performance.now();
        if (frame.kind === 'audio') {
          if (canRenderAudio(frame)) post(frame);
        } else if (inFlight < NDI_MAX_RECEIVE_IN_FLIGHT) {
          inFlight += 1;
          post(frame);
        } else newest = frame;
      }
    } catch (error) {
      if (active()) port.postMessage({ type: 'error', message: errorMessage(error) } satisfies NdiReceivePortMessage);
    }
  }

  async function handle(command: NdiHostCommand, port?: NdiMediaPort): Promise<unknown> {
    switch (command.type) {
      case 'discover':
        return getNative().discoverSources(2000);
      case 'startReceive': {
        if (!port) throw new Error('The NDI receiver has no media port.');
        const { source, includeAudio, bandwidth } = command;
        const running = [...receivers.values()].filter((receiver) => receiver.bandwidth === bandwidth).length;
        if (running >= NDI_MAX_RECEIVERS[bandwidth]) throw new Error('Too many NDI receivers are running.');
        const receiverId = await getNative().createReceiver(source, { includeAudio, videoFormat: 'I422', bandwidth });
        receivers.set(receiverId, { port, bandwidth });
        void pumpReceiver(receiverId, port);
        return receiverId;
      }
      case 'stopReceive': {
        const receiver = receivers.get(command.receiverId);
        if (!receiver) return undefined;
        await getNative().destroyReceiver(command.receiverId);
        receivers.delete(command.receiverId);
        receiver.port.close();
        return undefined;
      }
      case 'startSend': {
        if (!port) throw new Error('The NDI sender has no media port.');
        if (closing || senders.size > 0 || stoppingSenders.size > 0) throw new Error('Only one NDI sender can run at a time.');
        const senderName = command.settings.senderName;
        getNative().initializeSender({ ...command.settings, withAlpha: false });
        reportedAudioDrops = 0;
        nextAudioDropReportAt = 0;
        attachSender(command.settings, port);
        return senderName;
      }
      case 'sendAudio': {
        if (!senders.has(command.senderName)) throw new Error('The NDI sender is no longer active.');
        const api = getNative();
        api.sendAudioFrame(command.senderName, command.data, command.sampleRate, command.channels, command.samplesPerChannel);
        // Native drops occur after enqueue. Report their cumulative count
        // without interrupting a live output or logging on every packet.
        const dropped = api.getDroppedAudioFrames?.(command.senderName) ?? 0;
        const now = performance.now();
        if (dropped > reportedAudioDrops && now >= nextAudioDropReportAt) {
          console.warn(`[Stream NDI] ${dropped - reportedAudioDrops} audio frames dropped (${dropped} total) for ${command.senderName}`);
          reportedAudioDrops = dropped;
          nextAudioDropReportAt = now + 5000;
        }
        return undefined;
      }
      case 'stopSend':
        await stopSender(command.senderName);
        return undefined;
      case 'destroy': {
        closing = true;
        const api = native;
        if (api) {
          await Promise.allSettled([...receivers.keys()].map((receiverId) => api.destroyReceiver(receiverId)));
          await Promise.allSettled([...senders.keys()].map(stopSender).concat([...stoppingSenders.values()]));
        }
        receivers.clear();
        senders.clear();
        return undefined;
      }
    }
  }

  return { handle };
}

function canRenderAudio(frame: Extract<NdiReceivedFrame, { kind: 'audio' }>): boolean {
  return frame.sampleRate >= 8_000 && frame.sampleRate <= MAX_RENDER_AUDIO_SAMPLE_RATE
    && frame.channels <= MAX_RENDER_AUDIO_CHANNELS && frame.samplesPerChannel <= MAX_RENDER_AUDIO_SAMPLES_PER_CHANNEL;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 1024) : 'NDI operation failed.';
}

export function loadNdiNative(): NdiNativeApi {
  return require('@lumacast/ndi-native') as NdiNativeApi;
}
