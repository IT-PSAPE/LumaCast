// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ broken: true, mode: 'stream' }));

vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode, settingsTab: 'appearance' } }),
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-outputs-wanted', () => ({
  useStreamOutputsWanted: () => false,
}));
vi.mock('../../../apps/cast/renderer/application/stream/stream-runtime', async () => {
  const { createElement } = await import('react');
  return { default: ({ placement }: { placement: string }) => {
    if (fixture.broken) throw new Error('Studio chunk failed');
    return createElement('div', null, 'Studio: ' + placement);
  } };
});

import { StreamHost } from '../../../apps/cast/renderer/application/stream/stream-host';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('retries a failed studio subtree and keeps the rest of the workbench available', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const view = render(<><div>Show controls</div><StreamHost /></>);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Studio chunk failed');
  expect(screen.getByText('Show controls')).toBeTruthy();
  fixture.broken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Studio: screen')).toBeTruthy();
  fixture.mode = 'show';
  view.rerender(<><div>Show controls</div><StreamHost /></>);
  expect(screen.getByText('Studio: none')).toBeTruthy();
  log.mockRestore();
});
