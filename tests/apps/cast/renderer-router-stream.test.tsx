// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';
import { WorkbenchScreenRouter } from '../../../apps/cast/renderer/workbench-screen-router';

vi.mock('../../../apps/cast/renderer/screens/show/page', () => ({
  ShowScreen: () => <h1>Show screen</h1>,
}));
vi.mock('../../../apps/cast/renderer/application/use-keyboard-shortcuts', () => ({
  useKeyboardShortcuts: () => undefined,
}));

function ModeControls() {
  const { actions: { setWorkbenchMode } } = useWorkbench();
  return (
    <>
      <button onClick={() => setWorkbenchMode('stream')}>Open Stream</button>
      <button onClick={() => setWorkbenchMode('show')}>Open Show</button>
      <div data-testid="router"><WorkbenchScreenRouter /></div>
    </>
  );
}

afterEach(() => { cleanup(); localStorage.clear(); });

it('leaves Stream rendering to its sibling and restores Show when returning', () => {
  render(<WorkbenchProvider><ModeControls /></WorkbenchProvider>);
  const router = within(screen.getByTestId('router'));
  expect(router.getByRole('heading', { name: 'Show screen' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Open Stream' }));
  expect(router.queryByRole('heading')).toBeNull();
  expect(screen.getByTestId('router').childElementCount).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: 'Open Show' }));
  expect(router.getByRole('heading', { name: 'Show screen' })).toBeTruthy();
});

it('opens Show on a fresh mount after Stream was the last active mode', () => {
  const { unmount } = render(<WorkbenchProvider><ModeControls /></WorkbenchProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open Stream' }));
  unmount();

  render(<WorkbenchProvider><ModeControls /></WorkbenchProvider>);
  expect(within(screen.getByTestId('router')).getByRole('heading', { name: 'Show screen' })).toBeTruthy();
});
