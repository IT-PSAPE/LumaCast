// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { buildLiveQuitPrompt, confirmLiveQuit, describeLiveActivity, isLive } from '../../../../packages/stream-host/src/live-quit-policy';

describe('live quit policy', () => {
  it('is not live when nothing is streaming or recording', () => {
    expect(isLive({ streamOutputs: 0, recordings: 0 })).toBe(false);
    expect(isLive({ streamOutputs: 1, recordings: 0 })).toBe(true);
    expect(isLive({ streamOutputs: 0, recordings: 2 })).toBe(true);
  });

  it('describes streams and recordings', () => {
    expect(describeLiveActivity({ streamOutputs: 1, recordings: 0 })).toBe('a live stream');
    expect(describeLiveActivity({ streamOutputs: 2, recordings: 1 })).toBe('2 live streams and a recording');
  });

  it('defaults to Cancel and offers Stop and quit', () => {
    const prompt = buildLiveQuitPrompt({ streamOutputs: 1, recordings: 1 });
    expect(prompt.buttons).toEqual(['Stop and quit', 'Cancel']);
    expect(prompt.defaultId).toBe(1);
    expect(prompt.cancelId).toBe(1);
    expect(prompt.detail).toContain('Recordings will be finalized');
  });

  it('names the reload that would end them', async () => {
    const show = vi.fn(async () => ({ response: 0 }));
    await expect(confirmLiveQuit({ streamOutputs: 1, recordings: 0 }, show, 'reload')).resolves.toBe(true);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Stop a live stream and reload?', detail: 'Reloading ends it immediately.', buttons: ['Stop and reload', 'Cancel'],
    }));
  });

  it('skips the dialog when not live', async () => {
    const show = vi.fn();
    await expect(confirmLiveQuit({ streamOutputs: 0, recordings: 0 }, show)).resolves.toBe(true);
    expect(show).not.toHaveBeenCalled();
  });

  it('proceeds only when Stop and quit is chosen', async () => {
    const live = { streamOutputs: 1, recordings: 0 };
    await expect(confirmLiveQuit(live, async () => ({ response: 0 }))).resolves.toBe(true);
    await expect(confirmLiveQuit(live, async () => ({ response: 1 }))).resolves.toBe(false);
  });

  it('keeps the broadcast when the dialog fails', async () => {
    await expect(confirmLiveQuit({ streamOutputs: 1, recordings: 0 }, async () => { throw new Error('no window'); })).resolves.toBe(false);
  });
});
