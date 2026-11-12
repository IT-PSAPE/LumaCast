import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../../../../../apps/chord/renderer/components/error-boundary';

afterEach(cleanup);

let shouldThrow = true;
function Flaky() {
  if (shouldThrow) throw new Error('boom');
  return <p>Recovered content</p>;
}

describe('ErrorBoundary', () => {
  it('contains a render failure to its region and reloads the view without touching siblings', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    shouldThrow = true;
    render(<>
      <p>Timeline stays</p>
      <ErrorBoundary region="Inspector"><Flaky /></ErrorBoundary>
    </>);

    expect(screen.getByRole('alert')).toHaveTextContent('Inspector stopped working');
    expect(screen.getByRole('alert')).toHaveTextContent('Your project is unchanged');
    expect(screen.getByText('Timeline stays')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart window' })).toBeNull();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reload view' }));
    expect(screen.getByText('Recovered content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    consoleError.mockRestore();
  });

  it('stays on the fallback while the failure persists', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    shouldThrow = true;
    render(<ErrorBoundary region="Preview"><Flaky /></ErrorBoundary>);
    fireEvent.click(screen.getByRole('button', { name: 'Reload view' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Preview stopped working');
    consoleError.mockRestore();
  });

  it('the root variant also offers a full window restart', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    shouldThrow = true;
    render(<ErrorBoundary region="LumaChord" variant="root"><Flaky /></ErrorBoundary>);
    expect(screen.getByRole('button', { name: 'Restart window' })).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
