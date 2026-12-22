// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CastGatewayToasts } from '@renderer/application/gateway-toasts';
import { reportCastError } from '@renderer/runtime/cast-gateway';
import { markErrorShown } from '@renderer/runtime/readable-error';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('replaces repeated gateway errors for the same operation', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const view = render(<CastGatewayToasts />);
  act(() => {
    reportCastError('Delete theme', new Error('first failure'));
    reportCastError('Delete theme', new Error('retry failed'));
    reportCastError('Save slide', 'offline');
  });
  expect(screen.getByText('Delete theme failed')).toBeTruthy();
  expect(screen.queryByText('first failure')).toBeNull();
  expect(screen.getByText('retry failed')).toBeTruthy();
  expect(screen.getByText('Save slide failed')).toBeTruthy();
  view.unmount();
  act(() => { reportCastError('After unmount', 'offline'); });
  expect(screen.queryByText('After unmount failed')).toBeNull();
});

it('does not repeat a failure the operator has already been told about', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<CastGatewayToasts />);
  const refused = new Error('This slide is live.');
  markErrorShown(refused);
  act(() => { reportCastError('Menu command', refused); });
  expect(screen.queryByText('Menu command failed')).toBeNull();
});
