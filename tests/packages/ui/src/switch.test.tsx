import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Field, Switch } from '@lumacast/ui';

afterEach(cleanup);

describe('Switch', () => {
  it('renders an accessible, toggleable switch carrying its label as the accessible name', () => {
    const onCheckedChange = vi.fn();
    render(<Field><Field.Label>Auto-fit text</Field.Label><Switch checked={false} onCheckedChange={onCheckedChange} /></Field>);
    const control = screen.getByRole('switch', { name: 'Auto-fit text' });
    expect(control).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(control);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it('disables via Base UI, blocking clicks and exposing data-disabled', () => {
    const onCheckedChange = vi.fn();
    render(<Field><Field.Label>Auto-fit text</Field.Label><Switch checked={false} onCheckedChange={onCheckedChange} disabled /></Field>);
    const control = screen.getByRole('switch', { name: 'Auto-fit text' });
    expect(control.hasAttribute('data-disabled')).toBe(true);
    fireEvent.click(control);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it.each([false, true])('exposes checked=%s consistently on the disabled switch and thumb', (checked) => {
    const onCheckedChange = vi.fn();
    render(<Field><Field.Label>Auto-fit text</Field.Label><Switch checked={checked} onCheckedChange={onCheckedChange} disabled /></Field>);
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

describe('Switch button anatomy', () => {
  it('renders a real focusable <button type=button role=switch>', () => {
    const onCheckedChange = vi.fn();
    render(<Field><Field.Label>Audio sync</Field.Label><Switch checked={false} onCheckedChange={onCheckedChange} /></Field>);
    const control = screen.getByRole('switch', { name: 'Audio sync' });
    expect(control.tagName).toBe('BUTTON');
    expect(control).toHaveAttribute('type', 'button');
    fireEvent.click(control);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it('uses the composed Field.Label as its accessible name', () => {
    const onCheckedChange = vi.fn();
    render(<Field><Field.Label>Sync audio</Field.Label><Switch checked={false} onCheckedChange={onCheckedChange} /></Field>);
    const control = screen.getByRole('switch', { name: 'Sync audio' });
    expect(control).toBeTruthy();
    fireEvent.click(screen.getByText('Sync audio'));
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });
});
