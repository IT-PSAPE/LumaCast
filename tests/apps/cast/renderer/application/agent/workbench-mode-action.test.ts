import { describe, expect, it, vi } from 'vitest';
import { executeRendererAction, InvalidActionParamsError, type RendererActionContexts } from '../../../../../../apps/cast/renderer/application/agent/renderer-action-executors';

function contexts() {
  const setWorkbenchMode = vi.fn();
  return { setWorkbenchMode, contexts: { playback: {}, workbench: { actions: { setWorkbenchMode } } } as unknown as RendererActionContexts };
}

describe('workbench.setMode (agent action)', () => {
  it('switches to Stream', async () => {
    const { setWorkbenchMode, contexts: value } = contexts();
    await expect(executeRendererAction('workbench.setMode', { mode: 'stream' }, value)).resolves.toEqual({ mode: 'stream' });
    expect(setWorkbenchMode).toHaveBeenCalledWith('stream');
  });

  it('still switches to every other mode', async () => {
    for (const mode of ['show', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'settings']) {
      const { setWorkbenchMode, contexts: value } = contexts();
      await executeRendererAction('workbench.setMode', { mode }, value);
      expect(setWorkbenchMode).toHaveBeenCalledWith(mode);
    }
  });

  it('rejects a mode that does not exist', async () => {
    const { setWorkbenchMode, contexts: value } = contexts();
    await expect(executeRendererAction('workbench.setMode', { mode: 'broadcast' }, value)).rejects.toBeInstanceOf(InvalidActionParamsError);
    expect(setWorkbenchMode).not.toHaveBeenCalled();
  });
});
