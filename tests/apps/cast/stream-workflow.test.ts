// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamHost } from '../../../apps/cast/renderer/application/stream/stream-host';
import { useStreamRuntimeStart } from '../../../apps/cast/renderer/application/stream/use-stream-runtime-start';

const fixture = vi.hoisted(() => ({
  mode: 'show', tab: 'general', outputWanted: false, mounted: vi.fn(), unmounted: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode, settingsTab: fixture.tab } }),
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-outputs-wanted', () => ({
  useStreamOutputsWanted: () => fixture.outputWanted,
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-start-panel', () => ({
  StreamStartPanel: () => null,
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-runtime', async () => {
  const { createElement, useEffect } = await import('react');
  return {
    default: ({ placement }: { placement: string }) => {
      useEffect(() => {
        fixture.mounted();
        return () => { fixture.unmounted(); };
      }, []);
      return createElement('div', { 'data-testid': 'runtime', 'data-placement': placement });
    },
  };
});

beforeEach(() => {
  fixture.mode = 'show';
  fixture.tab = 'general';
  fixture.outputWanted = false;
  fixture.mounted.mockClear();
  fixture.unmounted.mockClear();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'castApi');
});

describe('Cast Stream lifecycle', () => {
  it('keeps Stream mounted across mode changes and routes its settings', async () => {
    const view = render(createElement(StreamHost));
    expect(view.queryByTestId('runtime')).toBeNull();
    fixture.mode = 'stream';
    view.rerender(createElement(StreamHost));
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledOnce());
    expect(view.getByTestId('runtime').dataset.placement).toBe('screen');
    fixture.mode = 'show';
    view.rerender(createElement(StreamHost));
    expect(view.getByTestId('runtime').dataset.placement).toBe('none');
    fixture.mode = 'settings';
    fixture.tab = 'stream-audio';
    view.rerender(createElement(StreamHost));
    expect(view.getByTestId('runtime').dataset.placement).toBe('settings');
    expect(fixture.unmounted).not.toHaveBeenCalled();
    view.unmount();
    expect(fixture.unmounted).toHaveBeenCalledOnce();
  });

  it('starts Stream for an active output while Show is visible', async () => {
    fixture.outputWanted = true;
    const view = render(createElement(StreamHost));
    await waitFor(() => expect(fixture.mounted).toHaveBeenCalledOnce());
    expect(view.getByTestId('runtime').dataset.placement).toBe('none');
    fixture.outputWanted = false;
    view.rerender(createElement(StreamHost));
    expect(fixture.unmounted).not.toHaveBeenCalled();
  });

  it('recovers from a failed runtime start on retry', async () => {
    const startStreamRuntime = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    Reflect.set(window, 'castApi', { startStreamRuntime });
    const { result } = renderHook(useStreamRuntimeStart);
    await waitFor(() => expect(result.current.start).toEqual({ status: 'failed', message: 'offline' }));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.start).toEqual({ status: 'started' }));
    expect(startStreamRuntime).toHaveBeenCalledTimes(2);
  });
});
