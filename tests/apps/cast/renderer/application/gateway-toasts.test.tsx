import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { CastGatewayToasts } from '../../../../../apps/cast/renderer/application/gateway-toasts';
import { guarded, reportCastError } from '../../../../../apps/cast/renderer/runtime/cast-gateway';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CastGatewayToasts', () => {
  it('surfaces a reported gateway error as a persistent error toast, one per operation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<CastGatewayToasts />);
    act(() => { reportCastError('Delete theme', new Error('locked')); });
    expect(await screen.findByText('Delete theme failed')).toBeTruthy();
    expect(screen.getByText('locked')).toBeTruthy();

    act(() => { reportCastError('Delete theme', new Error('still locked')); });
    expect(screen.getAllByText('Delete theme failed')).toHaveLength(1);
    expect(screen.getByText('still locked')).toBeTruthy();
  });

  it('reports a rejected guarded call', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<CastGatewayToasts />);
    await act(async () => { await guarded('Import bundle', () => Promise.reject(new Error('corrupt'))); });
    expect(await screen.findByText('Import bundle failed')).toBeTruthy();
  });

  it('stops reporting once unmounted', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = render(<CastGatewayToasts />);
    view.unmount();
    expect(() => reportCastError('Anything', new Error('x'))).not.toThrow();
  });
});
