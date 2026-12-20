import type { NdiHostCommand } from './ndi-host-protocol';

const MAX_RECEIVERS = 8;
// Keep native receive polls nonblocking. The renderer backs off 8ms on null
// frames, so offline sources don't occupy the addon worker pool while waiting.
const MAX_RECEIVE_WAIT_MS = 0;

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
> & Partial<Pick<typeof import('@lumacast/ndi-native'), 'getDroppedAudioFrames'>>;

export function createNdiHostRuntime(loadNative: () => NdiNativeApi) {
  let native: NdiNativeApi | null = null;
  const receivers = new Set<string>();
  const senders = new Set<string>();
  const videoJobs = new Map<string, Promise<void>>();
  const stoppingSenders = new Map<string, Promise<void>>();
  let closing = false;
  let reportedAudioDrops = 0;
  let nextAudioDropReportAt = 0;
  const getNative = () => native ??= loadNative();

  function stopSender(name: string): Promise<void> {
    const stopping = stoppingSenders.get(name);
    if (stopping) return stopping;
    if (!senders.delete(name)) return Promise.resolve();
    // Finish the native reader before destroying its sender and buffers.
    const task = (async () => {
      await videoJobs.get(name)?.catch(() => undefined);
      getNative().destroySender(name);
    })().finally(() => stoppingSenders.delete(name));
    stoppingSenders.set(name, task);
    return task;
  }

  async function handle(command: NdiHostCommand): Promise<unknown> {
    switch (command.type) {
      case 'discover':
        return getNative().discoverSources(2000);
      case 'startReceive': {
        if (receivers.size >= MAX_RECEIVERS) throw new Error('Up to eight NDI receivers can run at a time.');
        const receiverId = await getNative().createReceiver(command.source, { includeAudio: command.includeAudio });
        receivers.add(receiverId);
        return receiverId;
      }
      case 'readFrame': {
        if (!receivers.has(command.receiverId)) throw new Error('The NDI receiver is no longer active.');
        return await getNative().receiveFrame(command.receiverId, MAX_RECEIVE_WAIT_MS);
      }
      case 'stopReceive': {
        if (!receivers.has(command.receiverId)) return undefined;
        await getNative().destroyReceiver(command.receiverId);
        receivers.delete(command.receiverId);
        return undefined;
      }
      case 'startSend': {
        if (closing || senders.size > 0 || stoppingSenders.size > 0) throw new Error('Only one NDI sender can run at a time.');
        const senderName = command.settings.senderName;
        getNative().initializeSender({ ...command.settings, withAlpha: false });
        reportedAudioDrops = 0;
        nextAudioDropReportAt = 0;
        senders.add(senderName);
        return senderName;
      }
      case 'sendVideo': {
        if (!senders.has(command.senderName)) throw new Error('The NDI sender is no longer active.');
        if (videoJobs.has(command.senderName)) throw new Error('The NDI video sender is busy.');
        const api = getNative();
        // Older installed addons can still send frames synchronously.
        const job = typeof api.sendRgbaFrameAsync === 'function'
          ? api.sendRgbaFrameAsync(command.senderName, command.data, command.width, command.height)
          : Promise.resolve(api.sendRgbaFrame(command.senderName, command.data, command.width, command.height));
        videoJobs.set(command.senderName, job);
        try { await job; } finally { if (videoJobs.get(command.senderName) === job) videoJobs.delete(command.senderName); }
        return undefined;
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
          await Promise.allSettled([...receivers].map((receiverId) => api.destroyReceiver(receiverId)));
          await Promise.allSettled([...senders].map(stopSender).concat([...stoppingSenders.values()]));
        }
        receivers.clear();
        senders.clear();
        return undefined;
      }
    }
  }

  return { handle };
}

export function loadNdiNative(): NdiNativeApi {
  return require('@lumacast/ndi-native') as NdiNativeApi;
}
