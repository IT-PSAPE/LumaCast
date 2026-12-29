import { expect, it, vi } from 'vitest';
import { neutralRecipe } from '@lumacast/photo-model';
import type { RenderedPixels, RenderRequest } from '@lumacast/photo-imaging';
import { EngineClient, type EngineHost } from '../../../apps/flux/main/engine/client';
import type { HostToMain, MainToHost } from '../../../apps/flux/main/engine/protocol';
import { WindowRenders } from '../../../apps/flux/main/engine/window-renders';

/** A host process that goes down on photos called "bad". */
function processes() {
  const starts: { sent: MainToHost[] }[] = [];
  const start = (): EngineHost => {
    let down = false;
    const sent: MainToHost[] = [];
    const listeners: { message?: (message: HostToMain) => void; exit?: (code: number) => void } = {};
    starts.push({ sent });
    setTimeout(() => listeners.message?.({ type: 'ready' }));
    return {
      postMessage(message) {
        sent.push(message);
        if (message.type !== 'call') return;
        setTimeout(() => {
          if (down) return;
          if (message.args[0] === 'bad') {
            down = true;
            listeners.exit?.(139);
          } else listeners.message?.({ type: 'answer', call: message.call, value: `measured ${message.args[0]}` });
        }, message.args[0] === 'bad' ? 5 : 15);
      },
      on(event: 'message' | 'exit', listener: never) { listeners[event] = listener; },
      kill: () => true,
    };
  };
  return { starts, start };
}

it('restarts the engine after a crash, and only the photo that caused it fails', async () => {
  const { starts, start } = processes();
  const connect = vi.fn();
  const client = new EngineClient(start, connect);
  client.setPaths([{ id: 'a', path: '/a.jpg' }]);
  const results = await Promise.allSettled(['one', 'bad', 'two', 'three'].map((path) => client.engine.measure(path)));
  expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  expect(await client.engine.measure('after')).toBe('measured after');
  expect(starts).toHaveLength(3);
  // The new process knows the library, and gets a new connection to the window.
  expect(starts[2]!.sent[0]).toEqual({ type: 'paths', changes: [['a', '/a.jpg']] });
  expect(connect).toHaveBeenCalledTimes(3);
});

it('has pictures made ahead wait for those on screen', async () => {
  const drawn: Record<number, string | undefined> = {};
  const renders = new WindowRenders(async ({ maxEdge, priority }: RenderRequest): Promise<RenderedPixels> => {
    drawn[maxEdge!] = priority;
    return { width: 1, height: 1, data: new Uint8Array(4) };
  });
  renders.know([['1', '/photos/1.jpg']]);
  await Promise.all(['stage', 'ahead', 'grid-ahead', undefined].map((lane, maxEdge) => renders.render({ id: '1', recipe: neutralRecipe(), maxEdge, lane })));
  expect(drawn).toEqual({ 0: 'interactive', 1: 'visible', 2: 'background', 3: 'visible' });
});

it('draws only the newest of the requests that wait on one lane', async () => {
  const drawn: number[] = [];
  const renders = new WindowRenders(async ({ path, maxEdge }: RenderRequest): Promise<RenderedPixels> => {
    expect(path).toBe('/photos/1.jpg');
    drawn.push(maxEdge!);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { width: maxEdge!, height: 1, data: new Uint8Array(4) };
  });
  const ask = (maxEdge: number, lane?: string) => renders.render({ id: '1', recipe: neutralRecipe(), maxEdge, lane });
  const all = [ask(1, 'stage'), ask(2, 'stage'), ask(3, 'stage'), ask(9), ask(4, 'histogram')];
  // The photo's path arrives a moment after it was asked for.
  renders.know([['1', '/photos/1.jpg']]);
  expect((await Promise.all(all)).map((frame) => frame?.width ?? null)).toEqual([1, null, 3, 9, 4]);
  expect(drawn).not.toContain(2);
});
