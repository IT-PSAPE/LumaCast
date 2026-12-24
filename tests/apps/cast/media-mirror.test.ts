import { afterEach, expect, it, vi } from 'vitest';
import { MediaMirror } from '../../../apps/cast/main/session/media-mirror';

const clock = {
  now: () => performance.now(),
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
  clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

let mirror: MediaMirror | null = null;
afterEach(() => { mirror?.stop(); mirror = null; });

/** Lists what is still missing, with an edit arriving every time it looks. */
function underSteadyEdits(files: string[]) {
  const waiting = [...files];
  const copied: string[] = [];
  mirror = new MediaMirror({
    clock: clock as never, retryMs: 60_000,
    missing: async () => {
      const listed = [...waiting];
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (listed.length > 0) mirror!.refresh();
      return listed;
    },
    fetch: async () => new Response('bytes'),
    receive: async (name) => { copied.push(name); waiting.splice(waiting.indexOf(name), 1); },
    onPending: () => {},
  });
  return copied;
}

it('keeps copying files, the most urgent first, while the project is being edited', async () => {
  const copied = underSteadyEdits(['live.png', 'next.png', 'later.png']);
  await vi.waitFor(() => expect(copied).toEqual(['live.png', 'next.png', 'later.png']));
});
