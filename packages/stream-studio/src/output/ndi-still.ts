import type { NdiSource, StreamNdiAPI } from '@lumacast/stream-model';
import { drawStill, type Still } from '../shared/stills';
import { ndiVideoFrame } from './ndi-frame-publisher';
import type { NdiVideo } from './ndi-media';
import { discardNdiMediaPort, waitForNdiMediaPort } from './ndi-media-port';
import { readNdiPort } from './ndi-port-reader';

/** One picture of what a sender shows, received small and without sound. */
export async function takeNdiStill(api: StreamNdiAPI, sender: NdiSource, signal: AbortSignal): Promise<Still> {
  const id = await api.startReceive(sender, false, 'lowest');
  try {
    if (signal.aborted) return null;
    const picture = await firstPicture(await waitForNdiMediaPort(id), signal);
    if (!picture) return null;
    const frame = ndiVideoFrame(picture, 0);
    try { return drawStill(frame, picture); } finally { frame.close(); }
  } finally {
    discardNdiMediaPort(id);
    // The bridge replaces an NDI process that cannot close a receiver.
    await api.stopReceive(id).catch(() => undefined);
  }
}

/** Null when the sender goes away or `signal` ends the wait. */
async function firstPicture(port: MessagePort, signal: AbortSignal): Promise<NdiVideo | null> {
  try {
    return await new Promise((resolve) => {
      if (signal.aborted) resolve(null);
      signal.addEventListener('abort', () => resolve(null), { once: true });
      readNdiPort(port, resolve, { onSignal: () => undefined, onAudio: () => undefined, onError: () => resolve(null) });
    });
  } finally { port.close(); }
}
