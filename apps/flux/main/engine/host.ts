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

const main = process.parentPort;
const toMain = (message: HostToMain) => main.postMessage(message);
const renders = new WindowRenders((request) => theEngine().render(request));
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
}
function connectWindow(port: MessagePortMain) {
  windowPort?.close();
  windowPort = port;
  port.on('message', ({ data }: { data: { call: number; request: ViewRequest } }) => {
    renders.render(data.request).then(
      (frame) => port.postMessage({ call: data.call, frame }),
      (error: Error) => port.postMessage({ call: data.call, error: error.message }),
    );
  });
  port.start();
}
toMain({ type: 'ready' });
