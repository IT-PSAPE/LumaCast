import type { VideoSize } from '../canvas/output-scaling';
import { createNdiFrameWriter } from './ndi-frame-writer';

export type NdiVideoWorkerRequest = { type: 'open'; size: VideoSize } | { type: 'frame'; frame: VideoFrame };

const worker = self as unknown as {
  onmessage: (event: MessageEvent<NdiVideoWorkerRequest>) => void;
  postMessage: (message: unknown) => void;
};
let write: ReturnType<typeof createNdiFrameWriter> | null = null;
const fail = (error: unknown) => worker.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });

worker.onmessage = async ({ data, ports }) => {
  if (data.type === 'open') {
    try { write = createNdiFrameWriter(ports[0]!, new OffscreenCanvas(1, 1), data.size, (result) => worker.postMessage(result)); }
    catch (error) { fail(error); }
    return;
  }
  try { await write?.(data.frame); }
  catch (error) { fail(error); }
  finally { data.frame.close(); }
};
worker.postMessage({ type: 'ready' });
