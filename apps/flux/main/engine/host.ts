// Runs in its own process (Electron's utilityProcess), so a file that brings
// the decoder down takes neither the window nor the library with it.
import type { MessagePortMain } from 'electron';
import { createPhotoEngine, type PhotoEngine } from '@lumacast/photo-imaging';
import type { ViewRequest } from '../../shared/desktop-api';
import type { HostToMain, MainToHost } from './protocol';
import { WindowRenders } from './window-renders';

let engine: PhotoEngine | undefined;
let unusable: Error | undefined;
try {
  engine = createPhotoEngine();
} catch (error) {
  unusable = error as Error;
}
const theEngine = () => {
  if (!engine) throw new Error(`The photo engine could not start: ${unusable?.message}`);
  return engine;
};

/**
 * On Linux, Electron loads the system's GLib and sharp brings its own. The two
 * get mixed up, so sharp cannot let go of the pictures it decodes, and only a
 * new process gives that memory back. Other systems keep the two apart.
 */
const TOO_MUCH = process.platform === 'linux' ? 3e9 : Infinity;
let full = false;

const main = process.parentPort;
const toMain = (message: HostToMain) => main.postMessage(message);
const renders = new WindowRenders((request) => theEngine().render(request), (path) => engine?.preload(path));
let windowPort: MessagePortMain | undefined;

main.on('message', ({ data, ports }: { data: MainToHost; ports: MessagePortMain[] }) => {
  if (data.type === 'paths') renders.know(data.changes);
  else if (data.type === 'window') connectWindow(ports[0]!);
  else void answer(data);
});
async function answer({ call, method, args }: Extract<MainToHost, { type: 'call' }>) {
  try {
    const run = theEngine()[method] as (...args: unknown[]) => unknown;
    toMain({ type: 'answer', call, value: await run.apply(engine, args) });
  } catch (error) {
    const { message, code } = error as NodeJS.ErrnoException;
    toMain({ type: 'answer', call, error: { message, ...(code && { code }) } });
  }
  if (full || process.memoryUsage.rss() < TOO_MUCH) return;
  full = true;
  toMain({ type: 'full' });
}
function connectWindow(port: MessagePortMain) {
  windowPort?.close();
  windowPort = port;
  port.on('message', ({ data }: { data: { call: number; request: ViewRequest } | { preload: string } }) => {
    if ('preload' in data) return void renders.preload(data.preload);
    renders.render(data.request).then(
      (frame) => port.postMessage({ call: data.call, frame }),
      (error: Error) => port.postMessage({ call: data.call, error: error.message }),
    );
  });
  port.start();
}
toMain({ type: 'ready' });
