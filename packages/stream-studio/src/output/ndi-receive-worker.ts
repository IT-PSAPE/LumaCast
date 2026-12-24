import { createNdiFramePublisher, type NdiFramePublisher } from './ndi-frame-publisher';
import type { NdiAudio } from './ndi-media';
import { readNdiPort } from './ndi-port-reader';

export type NdiReceiveWorkerRequest = { type: 'open'; writable: WritableStream<VideoFrame> } | { type: 'black' };
export type NdiReceiveWorkerReply = { type: 'signal'; frameRate: number } | { type: 'audio'; frame: NdiAudio } | { type: 'error'; message: string };

const worker = self as unknown as {
  onmessage: (event: MessageEvent<NdiReceiveWorkerRequest>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};
const reply = (message: NdiReceiveWorkerReply, transfer?: Transferable[]) => worker.postMessage(message, transfer);
const fail = (error: unknown) => reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
let publisher: NdiFramePublisher | null = null;

worker.onmessage = ({ data, ports }) => {
  if (data.type === 'black') { publisher?.black(); return; }
  try {
    publisher = createNdiFramePublisher(data.writable.getWriter(), fail);
    readNdiPort(ports[0]!, publisher.push, {
      onSignal: (frameRate) => reply({ type: 'signal', frameRate }),
      onAudio: (frame) => reply({ type: 'audio', frame }, [frame.data.buffer]),
      onError: fail,
    });
  } catch (error) { fail(error); }
};
worker.postMessage({ type: 'ready' });
