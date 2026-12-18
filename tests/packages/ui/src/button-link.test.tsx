import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Button, Tooltip } from '@lumacast/ui';

afterEach(cleanup);

describe('Button', () => {
  it('sets the pressed state and keeps the variant fill while loading', () => {
    const onClick = vi.fn();
    render(<Button variant="danger" pressed loading onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.className).toContain('bg-error-soft');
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
