import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Tally } from '../../../../packages/stream-studio/src/chrome/tally';

afterEach(cleanup);

describe('Stream Tally', () => {
  it.each([
    ['live', 'Live'], ['recording', 'Rec'], ['preview', 'Preview'], ['warning', 'Warning'], ['idle', 'Off air'],
  ] as const)('renders the %s state label', (state, label) => {
    render(<Tally state={state} />);
    expect(screen.getByText(label)).toBeTruthy();
  });

  it('composes a pulsing on-solid dot for live and allows an app label', () => {
    const { container } = render(<Tally state="live" label="PROGRAM" />);
    const dot = container.querySelector('.bg-on-solid');
    expect(screen.getByText('PROGRAM')).toBeTruthy();
    expect(dot).toBeTruthy();
    expect(dot?.querySelector('[class*="animate-ping"]')).toBeTruthy();
  });

  it('keeps warning quiet unless pulse is requested', () => {
    const { container, rerender } = render(<Tally state="warning" label="Reconnecting" />);
    expect(container.querySelector('[class*="animate-ping"]')).toBeNull();
    rerender(<Tally state="warning" label="Reconnecting" pulse />);
    expect(container.querySelector('[class*="animate-ping"]')).toBeTruthy();
  });
});
