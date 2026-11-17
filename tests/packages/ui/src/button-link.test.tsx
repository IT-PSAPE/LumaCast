import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Button, Link, Tooltip } from '@lumacast/ui';

afterEach(cleanup);

describe('Button', () => {
  it('sets the pressed state and keeps the variant fill while loading', () => {
    const onClick = vi.fn();
    render(<Button variant="success" pressed loading onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.className).toContain('bg-success-soft');
    expect(button.querySelector('[data-spinner]')).toBeTruthy();
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('requires an accessible label for icon buttons and composes a Tooltip wrapper', () => {
    render(<Tooltip content="Open settings"><Button.Icon label="Settings"><span>⚙</span></Button.Icon></Tooltip>);
    const button = screen.getByRole('button', { name: 'Settings' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.hasAttribute('title')).toBe(false);
  });
});

describe('Link', () => {
  it('renders navigation as a brand anchor', () => {
    render(<Link href="/settings">Settings</Link>);
    const link = screen.getByRole('link', { name: 'Settings' });
    expect(link.getAttribute('href')).toBe('/settings');
    expect(link.className).toContain('text-brand');
  });

  it('disables navigation and removes it from the tab order', () => {
    render(<Link href="/settings" disabled>Settings</Link>);
    const link = screen.getByRole('link', { name: 'Settings' });
    expect(link.getAttribute('href')).toBeNull();
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(link.tabIndex).toBe(-1);
    expect(fireEvent.click(link)).toBe(true);
  });
});
