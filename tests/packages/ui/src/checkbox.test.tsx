import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Checkbox } from '@lumacast/ui';

afterEach(cleanup);

describe('Checkbox', () => {
  it('renders an accessible, toggleable checkbox carrying its label as the accessible name', () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox checked={false} onCheckedChange={onCheckedChange} label="Include audio" />);
    const checkbox = screen.getByRole('checkbox', { name: 'Include audio' });
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(checkbox);
    // Base UI's onCheckedChange also passes an eventDetails object; the
    // package's own contract to its caller is a plain `(checked: boolean) => void`.
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it('renders the visible label text next to the box', () => {
    render(<Checkbox checked onCheckedChange={vi.fn()} label="Include audio" />);
    expect(screen.getByText('Include audio')).not.toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Include audio' })).toHaveAttribute('aria-checked', 'true');
  });

  it('uses external visible text as its accessible name through aria-labelledby', () => {
    render(
      <>
        <span id="audio-label">Audio bus</span>
        <Checkbox checked onCheckedChange={vi.fn()} aria-labelledby="audio-label" />
      </>,
    );
    expect(screen.getByRole('checkbox', { name: 'Audio bus' })).toHaveAttribute('aria-checked', 'true');
  });

  it('disables via Base UI, blocking clicks and exposing data-disabled', () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox checked={false} onCheckedChange={onCheckedChange} label="Include audio" disabled />);
    const checkbox = screen.getByRole('checkbox', { name: 'Include audio' });
    expect(checkbox.hasAttribute('data-disabled')).toBe(true);
    fireEvent.click(checkbox);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it.each([
    ['labelled', { label: 'Include audio' }],
    ['label hidden', { label: 'Include audio', hideLabel: true }],
    ['aria-label only', { 'aria-label': 'Include audio' }],
  ])('is exactly one tab stop (%s): the hidden form input is out of the tab order', (_name, props) => {
    const { container } = render(<Checkbox checked={false} onCheckedChange={vi.fn()} {...props} />);
    const focusable = Array.from(container.querySelectorAll<HTMLElement>('input, button, select, textarea, a[href], [tabindex]'))
      .filter((element) => !element.hasAttribute('disabled') && (element.tabIndex >= 0));
    expect(focusable).toHaveLength(1);
    expect(focusable[0]).toBe(screen.getByRole('checkbox'));
    expect(container.querySelector('input')?.tabIndex).toBe(-1);
  });
});
