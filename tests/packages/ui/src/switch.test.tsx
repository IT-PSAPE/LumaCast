import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Switch } from '@lumacast/ui';

afterEach(cleanup);

describe('Switch', () => {
  it('renders an accessible, toggleable switch carrying its label as the accessible name', () => {
    const onCheckedChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onCheckedChange} label="Auto-fit text" />);
    const control = screen.getByRole('switch', { name: 'Auto-fit text' });
    expect(control).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(control);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it('disables via Base UI, blocking clicks and exposing data-disabled', () => {
    const onCheckedChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onCheckedChange} label="Auto-fit text" disabled />);
    const control = screen.getByRole('switch', { name: 'Auto-fit text' });
    expect(control.hasAttribute('data-disabled')).toBe(true);
    fireEvent.click(control);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it.each([false, true])('exposes checked=%s consistently on the disabled switch and thumb', (checked) => {
    const onCheckedChange = vi.fn();
    render(<Switch checked={checked} onCheckedChange={onCheckedChange} label="Auto-fit text" disabled />);
    const control = screen.getByRole('switch', { name: 'Auto-fit text' });
    const thumb = control.querySelector('span');
    expect(control).toHaveAttribute('aria-checked', String(checked));
    expect(control).toHaveAttribute(checked ? 'data-checked' : 'data-unchecked');
    expect(thumb).toHaveAttribute(checked ? 'data-checked' : 'data-unchecked');
    expect(thumb).toHaveAttribute('data-disabled');
    fireEvent.click(control);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});

describe('Switch native + inlineLabel', () => {
  it('native renders a real focusable <button type=button role=switch>', () => {
    const onCheckedChange = vi.fn();
    render(<Switch native checked={false} onCheckedChange={onCheckedChange} label="Audio sync" />);
    const control = screen.getByRole('switch', { name: 'Audio sync' });
    expect(control.tagName).toBe('BUTTON');
    expect(control).toHaveAttribute('type', 'button');
    fireEvent.click(control);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it('default render is still not a button element', () => {
    render(<Switch checked onCheckedChange={() => undefined} label="x" />);
    expect(screen.getByRole('switch', { name: 'x' }).tagName).not.toBe('BUTTON');
  });

  it('inlineLabel names the switch and clicking the text toggles it', () => {
    const onCheckedChange = vi.fn();
    render(<Switch native checked={false} onCheckedChange={onCheckedChange} inlineLabel="Sync audio" />);
    const control = screen.getByRole('switch', { name: 'Sync audio' });
    expect(control).toBeTruthy();
    fireEvent.click(screen.getByText('Sync audio'));
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });
});
