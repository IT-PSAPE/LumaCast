import type { MessagePortMain } from 'electron';
import { NdiService, type NdiHostCommand, type NdiHostEvent } from '@lumacast/engine';
import {
  NDI_AUDIO_TRANSPORT_HANDSHAKE_TIMEOUT_MS,
  NDI_AUDIO_TRANSPORT_VERSION,
  NDI_FRAME_TRANSPORT_VERSION,
  NDI_FRAME_TRANSPORT_HANDSHAKE_TIMEOUT_MS,
  decodeNdiAudioTransportFrame,
  decodeNdiFrameTransportFrame,
  isNdiAudioTransportHandshake,
  isNdiFrameTransportAttemptId,
  isNdiFrameTransportHandshake,
  type NdiAudioTransportFallbackReason,
  type NdiFrameRelease,
  type NdiFrameTransportFallbackReason,
  type NdiOutputName,
} from '@lumacast/protocol';

const parentPort = process.parentPort;
if (!parentPort) {
  throw new Error('ndi-host must run as an Electron utility process (process.parentPort is null)');
}

let service: NdiService | null = null;
const directAttemptPorts = new Map<string, MessagePortMain>();

/** One transport kind (frame or audio): its live ports, handshake timers and handshake rules. */
interface PortTransport {
  ports: Map<NdiOutputName, MessagePortMain>;
  timers: Map<MessagePortMain, ReturnType<typeof setTimeout>>;
  version: number;
  handshakeTimeoutMs: number;
  isHandshake(message: unknown, name: NdiOutputName): boolean;
  /** Runs whenever a port stops being the live port for its output. */
  onPortGone?(port: MessagePortMain): void;
}

type FallbackReason = NdiFrameTransportFallbackReason | NdiAudioTransportFallbackReason;

const frameTransport: PortTransport = {
  ports: new Map(),
  timers: new Map(),
  version: NDI_FRAME_TRANSPORT_VERSION,
  handshakeTimeoutMs: NDI_FRAME_TRANSPORT_HANDSHAKE_TIMEOUT_MS,
  isHandshake: isNdiFrameTransportHandshake,
  onPortGone: removeDirectAttemptsForPort,
};
const audioTransport: PortTransport = {
  ports: new Map(),
  timers: new Map(),
  version: NDI_AUDIO_TRANSPORT_VERSION,
  handshakeTimeoutMs: NDI_AUDIO_TRANSPORT_HANDSHAKE_TIMEOUT_MS,
  isHandshake: isNdiAudioTransportHandshake,
};

function clearHandshakeTimer(transport: PortTransport, port: MessagePortMain): void {
  const timer = transport.timers.get(port);
  if (timer) clearTimeout(timer);
  transport.timers.delete(port);
}

function directAttemptKey(name: NdiOutputName, attemptId: string): string {
  return `${name}:${attemptId}`;
}

function removeDirectAttemptsForPort(port: MessagePortMain): void {
  for (const [key, candidate] of directAttemptPorts) {
    if (candidate === port) directAttemptPorts.delete(key);
  }
}

function forgetPort(transport: PortTransport, name: NdiOutputName, port: MessagePortMain): void {
  clearHandshakeTimer(transport, port);
  if (transport.ports.get(name) === port) transport.ports.delete(name);
  transport.onPortGone?.(port);
}

function closePort(transport: PortTransport, name: NdiOutputName, port: MessagePortMain): void {
  forgetPort(transport, name, port);
  try {
    port.close();
  } catch {
    // The peer may already have closed the channel.
  }
}

function postFallback(transport: PortTransport, name: NdiOutputName, port: MessagePortMain, reason: FallbackReason): void {
  try {
    port.postMessage({ type: 'fallback', name, reason });
  } catch {
    // The peer may have closed before it could receive the fallback notice.
  } finally {
    closePort(transport, name, port);
  }
}

/** Handshake, timeout, `close` and teardown shared by both transports; `onPayload` receives every message after the handshake. */
function attachPort(
  transport: PortTransport,
  name: NdiOutputName,
  port: MessagePortMain,
  onPayload: (message: unknown) => void,
): void {
  const previous = transport.ports.get(name);
  if (previous) closePort(transport, name, previous);
  transport.ports.set(name, port);
  let handshaken = false;
  transport.timers.set(port, setTimeout(() => {
    if (!handshaken && transport.ports.get(name) === port) {
      postFallback(transport, name, port, 'invalidHandshake');
    }
  }, transport.handshakeTimeoutMs));

  port.on('message', (messageEvent) => {
    const message = messageEvent.data;
    if (!handshaken) {
      if (!transport.isHandshake(message, name)) {
        postFallback(transport, name, port, 'invalidHandshake');
        return;
      }
      if (!service) {
        postFallback(transport, name, port, 'hostUnavailable');
        return;
      }
      handshaken = true;
      clearHandshakeTimer(transport, port);
      try {
        port.postMessage({ type: 'ready', version: transport.version, name });
      } catch {
        closePort(transport, name, port);
      }
      return;
    }

    if (message && typeof message === 'object' && (message as { type?: unknown }).type === 'close') {
      closePort(transport, name, port);
      return;
    }
    onPayload(message);
  });
  port.on('close', () => forgetPort(transport, name, port));
  port.start();
}

function postInvalidFrameRelease(name: NdiOutputName, attemptId: string | undefined, port: MessagePortMain): void {
  const release: NdiFrameRelease = {
    name,
    ...(attemptId ? { attemptId } : {}),
    accepted: false,
    reason: 'invalidPayload',
    releasedAtMs: Date.now(),
  };
  try {
    port.postMessage({ type: 'released', release });
  } catch {
    closePort(frameTransport, name, port);
  }
}

const NO_CAPTURE_TELEMETRY = {
  captureDurationMs: 0,
  readbackDurationMs: 0,
  skippedCaptures: 0,
  framesDroppedBackpressure: 0,
  correctiveFrameRetries: 0,
};

function attachFramePort(name: NdiOutputName, port: MessagePortMain): void {
  attachPort(frameTransport, name, port, (message) => {
    const frame = decodeNdiFrameTransportFrame(message, name);
    if (!frame) {
      const attemptIdCandidate = message && typeof message === 'object'
        ? (message as { attemptId?: unknown }).attemptId
        : undefined;
      const attemptId = isNdiFrameTransportAttemptId(attemptIdCandidate)
        ? attemptIdCandidate
        : undefined;
      if (service && attemptId) {
        const key = directAttemptKey(name, attemptId);
        directAttemptPorts.set(key, port);
        try {
          service.receiveFrame(name, new Uint8Array(), 0, 0, { attemptId, ...NO_CAPTURE_TELEMETRY });
        } catch {
          directAttemptPorts.delete(key);
          postInvalidFrameRelease(name, attemptId, port);
        }
      } else {
        postInvalidFrameRelease(name, attemptId, port);
      }
      return;
    }
    if (!service) {
      postFallback(frameTransport, name, port, 'hostUnavailable');
      return;
    }

    const telemetry = frame.telemetry
      ? { ...frame.telemetry, attemptId: frame.attemptId, hostReceivedAtMs: Date.now() }
      : { attemptId: frame.attemptId, ...NO_CAPTURE_TELEMETRY, hostReceivedAtMs: Date.now() };
    const key = directAttemptKey(name, frame.attemptId);
    directAttemptPorts.set(key, port);
    try {
      service.receiveFrame(name, new Uint8Array(frame.buffer), frame.width, frame.height, telemetry);
    } catch {
      directAttemptPorts.delete(key);
      try {
        port.postMessage({
          type: 'released',
          release: {
            name,
            attemptId: frame.attemptId,
            accepted: false,
            reason: 'nativeSendFailed',
            releasedAtMs: Date.now(),
          } satisfies NdiFrameRelease,
        });
      } catch {
        closePort(frameTransport, name, port);
      }
    }
  });
}

function attachAudioPort(name: NdiOutputName, port: MessagePortMain): void {
  attachPort(audioTransport, name, port, (message) => {
    const frame = decodeNdiAudioTransportFrame(message, name);
    if (!frame) {
      postFallback(audioTransport, name, port, 'invalidPayload');
      return;
    }
    if (!service) {
      postFallback(audioTransport, name, port, 'hostUnavailable');
      return;
    }

    try {
      service.receiveAudioFrame(
        name,
        new Float32Array(frame.buffer),
        frame.sampleRate,
        frame.channels,
        frame.samplesPerChannel,
      );
    } catch {
      // A rejected submission is a payload the host cannot send; the audio
      // transport has no asynchronously-releasable frame path, so the worker
      // gets the single fallback notice and the port dies.
      postFallback(audioTransport, name, port, 'invalidPayload');
    }
  });
}

function routeFrameRelease(release: NdiFrameRelease): void {
  const port = release.attemptId
    ? directAttemptPorts.get(directAttemptKey(release.name, release.attemptId))
    : undefined;
  if (!port) {
    emit({ type: 'frameReleased', release });
    return;
  }
  directAttemptPorts.delete(directAttemptKey(release.name, release.attemptId!));
  try {
    port.postMessage({ type: 'released', release });
  } catch {
    closePort(frameTransport, release.name, port);
  }
}

function emit(event: NdiHostEvent): void {
  parentPort!.postMessage(event);
}

parentPort.on('message', (event: { data: NdiHostCommand; ports?: MessagePortMain[] }) => {
  const cmd = event.data;

  if (cmd.type === 'init') {
    if (service) return;
    service = new NdiService({
      gpuRequired: true,
      outputConfigs: cmd.outputConfigs,
      senderNameHints: cmd.senderNameHints,
      onOutputConfigsChanged: (outputConfigs) => {
        emit({ type: 'outputConfigsChanged', outputConfigs });
      },
    });
    service.onOutputStateChanged((outputState) => {
      emit({ type: 'outputStateChanged', outputState });
    });
    service.onDiagnosticsChanged((diagnostics) => {
      emit({ type: 'diagnosticsChanged', diagnostics, senderNameHints: service?.getSenderNameHints() });
    });
    service.onFrameReleased(routeFrameRelease);
    emit({
      type: 'ready',
      gpuTransport: service.getGpuTransport(),
      outputState: service.getOutputState(),
      outputConfigs: service.getOutputConfigs(),
      diagnostics: service.getDiagnostics(),
    });
    return;
  }

  switch (cmd.type) {
    case 'attachFramePort': {
      const port = event.ports?.[0];
      if (port) attachFramePort(cmd.name, port);
      break;
    }
    case 'attachAudioPort': {
      const port = event.ports?.[0];
      if (port) attachAudioPort(cmd.name, port);
      break;
    }
    case 'setOutputEnabled':
      if (!service) return;
      service.setOutputEnabled(cmd.name, cmd.enabled);
      break;
    case 'updateOutputConfig':
      if (!service) return;
      service.updateOutputConfig(cmd.name, cmd.config);
      break;
    case 'gpuSourceError':
      service?.reportGpuSourceError(cmd.message);
      break;
    case 'gpuFrame':
      if (service) void service.receiveSharedTextureFrame(cmd.name, cmd.handle, cmd.format, { ...cmd.telemetry, hostReceivedAtMs: Date.now() });
      break;
    case 'frame': {
      if (!service) return;
      const stampedTelemetry = cmd.telemetry
        ? { ...cmd.telemetry, hostReceivedAtMs: Date.now() }
        : undefined;
      service.receiveFrame(
        cmd.name,
        new Uint8Array(cmd.buffer),
        cmd.width,
        cmd.height,
        stampedTelemetry,
      );
      break;
    }
    case 'audio':
      if (!service) return;
      service.receiveAudioFrame(
        cmd.name,
        new Float32Array(cmd.buffer),
        cmd.sampleRate,
        cmd.channels,
        cmd.samplesPerChannel,
      );
      break;
    case 'flushBlackout': {
      if (!service) return;
      const { target, ...rest } = cmd.options ?? {};
      service.flushBlackoutAndDestroy(target, rest);
      break;
    }
    case 'destroy':
      for (const [name, port] of frameTransport.ports) closePort(frameTransport, name, port);
      for (const [name, port] of audioTransport.ports) closePort(audioTransport, name, port);
      if (service) {
        service.destroy();
        service = null;
      }
      emit({ type: 'teardownComplete' });
      break;
  }
});
