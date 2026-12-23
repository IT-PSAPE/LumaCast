import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { StreamNdiAPI, AudioTrack, StreamProject, StreamSource } from '@lumacast/stream-model';
import type { UseCaptureResult } from '../features/capture';
import { subscribeToCanvasFrames } from '../canvas/canvas-frames';
import { ndiAudioChannels, ndiOutputFormat, type NdiAudio, type NdiOutputFormat } from '../output/ndi-media';
import { createNdiVideoReceiver, type NdiVideoReceiver } from '../output/ndi-video-receiver';
import { discardNdiMediaPort, waitForNdiMediaPort } from '../output/ndi-media-port';
import { createNdiVideoSender, type NdiVideoSender } from '../output/ndi-video-sender';
import { NdiAudioQueue } from '../output/ndi-audio-queue';
import { createOutputSlots } from '../output/output-slots';
import ndiOutputProcessorUrl from '../audio/ndi-output-processor.js?url';

const PROGRAM_CHECK_MS = 100;

type ReceiveSession = { cancelled: boolean; signalTimer?: ReturnType<typeof setInterval>; id?: string; creation?: Promise<string>; stopTask?: Promise<void>; close: () => Promise<void> };
type SendSession = { owner: symbol; cancelled: boolean; id?: string; creation?: Promise<string>; stopTask?: Promise<void>; stopVideo?: () => void; context?: AudioContext; node?: AudioWorkletNode; input?: MediaStreamAudioSourceNode; audioQueue?: NdiAudioQueue; video?: NdiVideoSender };

export function useNdi({ api, sources, activeIds, capture, programCanvas, project, onError }: {
  api?: StreamNdiAPI;
  sources: StreamSource[];
  activeIds: ReadonlySet<string>;
  capture: UseCaptureResult;
  programCanvas: RefObject<HTMLCanvasElement | null>;
  project: StreamProject | null;
  onError: (message: string) => void;
}) {
  const current = useRef({ capture, onError, project });
  current.current = { capture, onError, project };
  const receivers = useRef(new Map<string, ReceiveSession>());
  const receiverTeardowns = useRef(new Set<Promise<void>>());
  const sender = useRef<SendSession | null>(null);
  const studioOwner = useRef(Symbol('Stream NDI control'));
  const [sendOwner, setSendOwner] = useState<symbol | null>(null);
  const [sendRevision, setSendRevision] = useState(0);
  const [sendErrors, setSendErrors] = useState<ReadonlyMap<symbol, string>>(() => new Map());
  const [sending, setSending] = useState(false);
  const [activeFormat, setActiveFormat] = useState<NdiOutputFormat | null>(null);
  const [missedFrames, setMissedFrames] = useState(0);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({});
  const [retry, setRetry] = useState(0);

  // The ref reserves the sender synchronously, before React publishes its next state.
  const getSendOwner = useCallback(() => sender.current?.owner ?? null, []);
  const clearSendError = useCallback((owner: symbol) => {
    setSendErrors((errors) => {
      if (!errors.has(owner)) return errors;
      const next = new Map(errors); next.delete(owner); return next;
    });
  }, []);
  const stopSending = useCallback(async (owner = studioOwner.current) => {
    const session = sender.current;
    if (!session || session.owner !== owner) return;
    if (session.stopTask) return session.stopTask;
    session.cancelled = true;
    setSending(false);
    setStarting(false);
    setStopping(true);
    session.stopVideo?.();
    session.video?.close();
    session.input?.disconnect();
    session.node?.disconnect();
    session.node?.port.close();
    const audioStopped = session.audioQueue?.close();
    session.stopTask = (async () => {
      await session.context?.close().catch(() => undefined);
      await audioStopped;
      const id = await session.creation?.catch(() => undefined) ?? session.id;
      if (id) discardNdiMediaPort(id);
      if (id) await api?.stopSend(id).catch((error) => current.current.onError(`NDI output: ${String(error)}`));
      if (sender.current === session) {
        sender.current = null;
        setActiveFormat(null);
        setSendOwner(null);
        // Notify waiters even when React batches acquisition and release.
        setSendRevision((revision) => revision + 1);
        setStopping(false);
      }
    })();
    return session.stopTask;
  }, [api]);

  useEffect(() => {
    if (!api) return;
    const required = new Map(sources.filter((s) => s.kind === 'ndi' && activeIds.has(s.id) && s.ndiSourceName).map((s) => [s.id, s]));
    for (const [id, session] of receivers.current) {
      if (!required.has(id)) { session.close(); receivers.current.delete(id); }
    }
    setSourceErrors((old) => {
      if (Object.keys(old).every((id) => required.has(id))) return old;
      return Object.fromEntries(Object.entries(old).filter(([id]) => required.has(id)));
    });
    for (const [runtimeId, source] of required) {
      if (receivers.current.has(runtimeId)) continue;
      const session: ReceiveSession = { cancelled: false, close: () => Promise.resolve() };
      receivers.current.set(runtimeId, session);
      let stream: MediaStream | undefined;
      let video: NdiVideoReceiver | undefined;
      let audio: AudioContext | undefined;
      session.close = () => {
        if (session.stopTask) return session.stopTask;
        session.cancelled = true;
        clearInterval(session.signalTimer);
        video?.stop();
        stream?.getTracks().forEach((track) => track.stop());
        const audioClosing = audio?.close().catch(() => undefined);
        current.current.capture.stopRuntime(runtimeId);
        const stopTask = (async () => {
          if (audioClosing) await audioClosing;
          const id = session.id ?? await session.creation?.catch(() => undefined);
          if (id) discardNdiMediaPort(id);
          if (id) await api.stopReceive(id);
        })();
        session.stopTask = stopTask;
        receiverTeardowns.current.add(stopTask);
        void stopTask.then(
          () => receiverTeardowns.current.delete(stopTask),
          (error) => {
            receiverTeardowns.current.delete(stopTask);
            current.current.onError(`NDI source teardown: ${error instanceof Error ? error.message : String(error)}`);
          },
        );
        return stopTask;
      };
      const fail = (error: unknown) => {
        if (session.cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setSourceErrors((old) => ({ ...old, [runtimeId]: message }));
        current.current.onError(`NDI source: ${message}`);
        void session.close();
      };
      void (async () => {
        try {
          const pendingTeardowns = [...receiverTeardowns.current];
          if (pendingTeardowns.length > 0) await Promise.all(pendingTeardowns);
          if (session.cancelled) return;
          // A sender gets a new address each time it starts, so the saved one can be out of date. NDI finds the name.
          session.creation = api.startReceive({ name: source.ndiSourceName! }, source.captureAudioEnabled !== false);
          const id = await session.creation;
          session.id = id;
          if (session.cancelled) { await session.close(); return; }
          const port = await waitForNdiMediaPort(id);
          if (session.cancelled) { port.close(); return; }
          let destination: MediaStreamAudioDestinationNode | undefined;
          let nextAudioTime = 0;
          let lastVideo = performance.now();
          let signalLost = true;
          const play = (frame: NdiAudio) => {
            if (!audio || !destination || nextAudioTime > audio.currentTime + 0.25) return;
            const channels = ndiAudioChannels(frame);
            const buffer = audio.createBuffer(channels.length, frame.samplesPerChannel, frame.sampleRate);
            channels.forEach((samples, channel) => buffer.getChannelData(channel).set(samples));
            const node = audio.createBufferSource();
            node.buffer = buffer;
            node.connect(destination);
            node.onended = () => node.disconnect();
            nextAudioTime = Math.max(nextAudioTime, audio.currentTime + 0.02);
            node.start(nextAudioTime);
            nextAudioTime += buffer.duration;
          };
          const receiver = await createNdiVideoReceiver(port, {
            onError: fail,
            onAudio: (frame) => { try { if (!session.cancelled) play(frame); } catch (error) { fail(error); } },
            onSignal: () => {
              lastVideo = performance.now();
              if (!signalLost) return;
              signalLost = false;
              setSourceErrors((old) => { const next = { ...old }; delete next[runtimeId]; return next; });
            },
          });
          video = receiver;
          if (session.cancelled) { receiver.stop(); return; }
          stream = receiver.stream;
          if (source.captureAudioEnabled !== false) {
            audio = new AudioContext();
            destination = audio.createMediaStreamDestination();
            destination.stream.getAudioTracks().forEach((track) => stream!.addTrack(track));
            void audio.resume().catch(() => undefined);
          }
          await current.current.capture.attachRuntime(source, stream);
          if (session.cancelled) return;
          if (signalLost) setSourceErrors((old) => ({ ...old, [runtimeId]: 'Waiting for NDI video.' }));
          session.signalTimer = setInterval(() => {
            if (signalLost || performance.now() - lastVideo <= 3000) return;
            signalLost = true;
            receiver.black();
            setSourceErrors((old) => ({ ...old, [runtimeId]: 'NDI signal lost. Waiting for source.' }));
          }, 500);
        } catch (error) { fail(error); }
      })();
    }
  }, [api, sources, activeIds, retry]);

  useEffect(() => () => {
    for (const session of receivers.current.values()) session.close();
    receivers.current.clear();
    if (sender.current) void stopSending(sender.current.owner);
  }, [api, stopSending]);

  /** Errors belong to the requester, even if another output later acquires the sender. */
  const reportSendError = (owner: symbol, message: string) => {
    setSendErrors((errors) => new Map(errors).set(owner, message));
    current.current.onError(message);
  };

  const startSending = async (senderName: string, audioTrack: AudioTrack, owner = studioOwner.current) => {
    if (sender.current) return;
    clearSendError(owner);
    if (!api || !current.current.project || !programCanvas.current) {
      reportSendError(owner, !api ? 'NDI is unavailable in this build.' : 'NDI Program is not ready.');
      return;
    }
    const session: SendSession = { owner, cancelled: false };
    sender.current = session;
    setMissedFrames(0);
    setSendOwner(owner);
    setStarting(true);
    try {
      const output = current.current.project.output;
      const format = ndiOutputFormat(output);
      setActiveFormat(format);
      const size = { width: format.width, height: format.height };
      const fps = format.frameRateN / format.frameRateD;
      session.creation = api.startSend({ senderName: senderName.trim(), ...format });
      session.id = await session.creation;
      if (session.cancelled) return;
      const failSend = (error: unknown) => {
        if (!session.cancelled) { reportSendError(owner, `NDI output: ${String(error)}`); void stopSending(owner); }
      };
      session.video = await createNdiVideoSender(await waitForNdiMediaPort(session.id), size, failSend);
      if (session.cancelled) { session.video.close(); return; }
      const context = new AudioContext({ sampleRate: 48000 });
      session.context = context;
      await context.audioWorklet.addModule(ndiOutputProcessorUrl);
      if (session.cancelled) return;
      const input = context.createMediaStreamSource(current.current.capture.ensureMixer().destinationFor(audioTrack).stream);
      const node = new AudioWorkletNode(context, 'stream-ndi-output', { outputChannelCount: [2] });
      session.input = input; session.node = node;
      session.audioQueue = new NdiAudioQueue(
        (frame) => api.sendAudio(session.id!, frame),
        failSend,
      );
      node.port.onmessage = ({ data }) => {
        if (!session.cancelled && session.id) session.audioQueue?.enqueue(data);
      };
      input.connect(node); node.connect(context.destination);
      await context.resume();
      if (session.cancelled) return;
      // Send each picture as Program finishes it. A clock of our own would drift against Program's, which adds up to a
      // frame of delay and now and then repeats one picture and skips another.
      const slots = createOutputSlots(fps);
      let canvas: HTMLCanvasElement | null = null;
      let unsubscribe: (() => void) | undefined;
      let missed = 0;
      let lastSentAt = -Infinity;
      let lastReportAt = performance.now();
      const send = () => {
        if (session.cancelled || !canvas) return;
        lastSentAt = performance.now();
        try { if (!session.video!.send(canvas)) missed += 1; }
        catch (error) { failSend(error); }
      };
      const follow = () => {
        if (canvas !== programCanvas.current) {
          unsubscribe?.();
          canvas = programCanvas.current;
          slots.reset();
          unsubscribe = canvas ? subscribeToCanvasFrames(canvas, (_track, skipped = 0, rate = fps) => {
            const slot = slots.next(rate, skipped);
            missed += slot.missed;
            if (slot.due) send();
          }) : undefined;
        }
        const now = performance.now();
        if (now - lastSentAt >= PROGRAM_CHECK_MS) send();
        if (now - lastReportAt < 1000) return;
        if (missed > 0) setMissedFrames(missed);
        lastReportAt = now;
      };
      // Program can be mounted again, and a receiver still needs a picture while Program is held up.
      const watch = setInterval(follow, PROGRAM_CHECK_MS);
      session.stopVideo = () => { clearInterval(watch); unsubscribe?.(); };
      setSending(true); setStarting(false);
      follow();
    } catch (error) {
      if (!session.cancelled) reportSendError(owner, `NDI output: ${String(error)}`);
      if (sender.current === session) await stopSending(owner);
    }
  };

  const retrySource = (runtimeId: string) => {
    void receivers.current.get(runtimeId)?.close();
    receivers.current.delete(runtimeId);
    setRetry((value) => value + 1);
  };
  const studioOwnsSender = sendOwner === studioOwner.current;
  return {
    sending, starting, stopping, activeFormat, missedFrames, sendOwner, sendRevision, studioOwnsSender,
    sendError: sendErrors.get(studioOwner.current) ?? null, sendErrors,
    sourceErrors, startSending, stopSending, getSendOwner, clearSendError, retrySource,
  };
}
