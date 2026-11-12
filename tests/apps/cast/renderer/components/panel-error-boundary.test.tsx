import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PanelErrorBoundary, SIMULATE_PANEL_ERROR_EVENT } from '../../../../../apps/cast/renderer/components/feedback/panel-error-boundary';
import { ErrorBoundary } from '../../../../../apps/cast/renderer/components/feedback/error-boundary';

let shouldThrow = false;
function Flaky() {
  if (shouldThrow) throw new Error('boom');
  return <div>panel content</div>;
}

beforeEach(() => {
  shouldThrow = false;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as { castApi?: unknown }).castApi;
});

describe('PanelErrorBoundary', () => {
  it('contains a render error to its region and leaves siblings mounted', () => {
    shouldThrow = true;
    render(
      <div>
        <div>live output</div>
        <PanelErrorBoundary region="Inspector"><Flaky /></PanelErrorBoundary>
        <PanelErrorBoundary region="Library"><div>library ok</div></PanelErrorBoundary>
      </div>,
    );
    expect(screen.getByText('live output')).toBeTruthy();
    expect(screen.getByText('library ok')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-panel-region')).toBe('Inspector');
    expect(screen.getByText('This panel hit an error')).toBeTruthy();
  });

  it('Reload panel remounts the region and recovers once the fault is gone', () => {
    shouldThrow = true;
    render(<PanelErrorBoundary region="Canvas"><Flaky /></PanelErrorBoundary>);
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }));
    expect(screen.getByText('panel content')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps showing the fallback when the retry throws again', () => {
    shouldThrow = true;
    render(<PanelErrorBoundary region="Canvas"><Flaky /></PanelErrorBoundary>);
    fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }));
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('dev simulate event targets only the named region', () => {
    render(
      <div>
        <PanelErrorBoundary region="Chat"><div>chat</div></PanelErrorBoundary>
        <PanelErrorBoundary region="Playback"><div>playback</div></PanelErrorBoundary>
      </div>,
    );
    act(() => { window.dispatchEvent(new CustomEvent(SIMULATE_PANEL_ERROR_EVENT, { detail: 'Chat' })); });
    expect(screen.queryByText('chat')).toBeNull();
    expect(screen.getByText('playback')).toBeTruthy();
  });
});

describe('root ErrorBoundary reload', () => {
  it('goes through main recovery when the bridge provides reloadRenderer', () => {
    const reloadRenderer = vi.fn();
    (window as unknown as { castApi: unknown }).castApi = { reloadRenderer };
    shouldThrow = true;
    render(<ErrorBoundary><Flaky /></ErrorBoundary>);
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reloadRenderer).toHaveBeenCalledTimes(1);
  });
});
