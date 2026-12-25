import type { DesktopAPI, ViewFrame, ViewRequest } from '../shared/desktop-api';

type Answer = { call: number; frame?: { width: number; height: number; data: Uint8Array<ArrayBuffer>; histogram?: ViewFrame['histogram'] } | null; error?: string };

/**
 * Installs `window.lumaflux` in the page, with its connection to the engine.
 * Runs in the page's own world, so pixels arrive there without passing (and
 * being copied) through the preload script. The function is sent over as text:
 * it may use nothing from outside itself.
 */
export function installDesktopAPI(rest: Omit<DesktopAPI, 'render' | 'preload'>, portMessage: string) {
  const pending = new Map<number, { request: ViewRequest; tried: number; resolve: (frame: ViewFrame | null) => void; reject: (error: Error) => void }>();
  let port: MessagePort | undefined;
  let calls = 0;
  const send = (call: number) => {
    const waiting = pending.get(call)!;
    if (!port) return;
    waiting.tried++;
    port.postMessage({ call, request: waiting.request });
  };
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== portMessage || !event.ports[0]) return;
    port?.close();
    port = event.ports[0];
    port.onmessage = ({ data }: MessageEvent<Answer>) => {
      const waiting = pending.get(data.call);
      if (!waiting) return;
      pending.delete(data.call);
      if (data.error !== undefined) return waiting.reject(new Error(data.error));
      const { frame } = data;
      waiting.resolve(frame ? { ...frame, data: new Uint8ClampedArray(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength) } : null);
    };
    // The engine restarted under these. What fails twice is at fault itself.
    for (const [call, waiting] of [...pending]) {
      if (waiting.tried < 2) send(call);
      else {
        pending.delete(call);
        waiting.reject(new Error('This photo could not be processed'));
      }
    }
  });
  const api: DesktopAPI = {
    ...rest,
    render: (request) =>
      new Promise((resolve, reject) => {
        const call = ++calls;
        pending.set(call, { request, tried: 0, resolve, reject });
        send(call);
      }),
    preload: (id) => port?.postMessage({ preload: id }),
  };
  Object.defineProperty(window, 'lumaflux', { value: Object.freeze(api), enumerable: true });
}
