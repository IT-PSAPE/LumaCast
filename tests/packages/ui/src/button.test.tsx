import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Button } from '@lumacast/ui';

afterEach(cleanup);

describe('Button', () => {
  it('renders a real, focusable native button carrying the label and click handler', () => {
    const onClick = vi.fn();
    render(<Button label="Save" onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    // A real <button> gets Space/Enter activation for free from the browser
    // (jsdom does not simulate that default action for a raw keydown), so
    // asserting the native tag confirms keyboard users can operate it.
    expect(button.tagName).toBe('BUTTON');
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('disables via Base UI, blocking clicks and exposing data-disabled', () => {
    const onClick = vi.fn();
    render(<Button label="Save" disabled onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toBeDisabled();
    expect(button.hasAttribute('data-disabled')).toBe(true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('defaults to a type="button" so it never submits an enclosing form', () => {
    render(<Button label="Save">Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('lays out icon + label in a row: inline-flex, centered, gapped, no wrap', () => {
    render(<Button label="Save">Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    for (const rowClass of ['inline-flex', 'items-center', 'justify-center', 'gap-1.5', 'whitespace-nowrap']) {
      expect(button.className).toContain(rowClass);
    }
  });

  it('renders every variant without throwing and keeps the accessible label', () => {
    for (const variant of ['default', 'success', 'danger', 'ghost', 'primary', 'tinted', 'outline'] as const) {
      const { unmount } = render(<Button variant={variant} label={`Do ${variant}`}>{variant}</Button>);
      expect(screen.getByRole('button', { name: `Do ${variant}` })).not.toBeNull();
      unmount();
    }
  });

  it('success pressed state is distinct from resting and disabled styling still applies', () => {
    const { rerender } = render(<Button variant="success" label="Transition">Transition</Button>);
    const button = screen.getByRole('button', { name: 'Transition' });
    expect(button.className).toContain('bg-success-soft');
    expect(button.className).toContain('hover:bg-success-soft-hover');

    rerender(<Button variant="success" pressed label="Transition">Transition</Button>);
    expect(button.className).toContain('bg-success-soft-hover');
    expect(button.className).toContain('ring-success-border');

    rerender(<Button variant="success" disabled label="Transition">Transition</Button>);
    expect(button).toBeDisabled();
    expect(button.hasAttribute('data-disabled')).toBe(true);
    expect(button.className).toContain('data-disabled:opacity-50');
  });

  it.each(['default', 'success', 'danger', 'ghost', 'primary', 'tinted', 'outline'] as const)(
    'shows the expanded treatment for an open %s trigger without pressed semantics',
    (variant) => {
      render(<Button variant={variant} aria-haspopup="menu" aria-expanded="true" data-popup-open>Menu</Button>);
      const button = screen.getByRole('button', { name: 'Menu' });
      expect(button).toHaveAttribute('aria-expanded', 'true');
      expect(button).not.toHaveAttribute('aria-pressed');
      const openFill = variant === 'success' ? 'data-popup-open:bg-success-soft-hover'
        : variant === 'danger' ? 'data-popup-open:bg-error-soft-hover'
          : variant === 'primary' ? 'data-popup-open:bg-brand-solid-pressed'
            : variant === 'tinted' ? 'data-popup-open:bg-brand-soft-hover'
              : 'data-popup-open:bg-surface-pressed';
      expect(button.className).toContain(openFill);
    },
  );

  it('forwards ref to the native button node', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref} label="Save">Save</Button>);
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Save' }));
    const iconRef = createRef<HTMLButtonElement>();
    render(<Button.Icon ref={iconRef} label="Close"><svg aria-hidden /></Button.Icon>);
    expect(iconRef.current).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('shape="pill" renders the pill radius; default stays rounded-control', () => {
    render(<Button shape="pill" label="Pill">Pill</Button>);
    const pill = screen.getByRole('button', { name: 'Pill' });
    expect(pill.className).toContain('rounded-full');
    expect(pill.className).not.toContain('rounded-control');
    render(<Button label="Plain">Plain</Button>);
    expect(screen.getByRole('button', { name: 'Plain' }).className).toContain('rounded-control');
  });

  it.each([
    ['xs', 'h-button-xs'],
    ['sm', 'h-control-sm'],
    ['lg', 'h-control-md'],
    ['xl', 'h-button-xl'],
  ] as const)('text size %s renders %s', (size, cls) => {
    render(<Button size={size} label="S">S</Button>);
    const button = screen.getByRole('button', { name: 'S' });
    expect(button.className.split(/\s+/)).toContain(cls);
    if (size === 'lg') expect(button.className).not.toContain('h-button-xl');
  });

  it('md keeps its padding metrics with no explicit height', () => {
    render(<Button label="M">M</Button>);
    const button = screen.getByRole('button', { name: 'M' });
    expect(button.className).toContain('py-1.5');
    expect(button.className).not.toMatch(/(^|\s)h-/);
  });

  it.each([
    ['xs', 'size-button-icon-xs'],
    ['sm', 'size-control-sm'],
    ['md', 'size-control-md'],
    ['lg', 'size-control-md'],
    ['xl', 'size-control-lg'],
  ] as const)('icon size %s renders %s', (size, cls) => {
    render(<Button.Icon size={size} label="I"><svg aria-hidden /></Button.Icon>);
    expect(screen.getByRole('button', { name: 'I' }).className.split(/\s+/)).toContain(cls);
  });

  describe('Button.Icon', () => {
    it('renders a native button with an aria-label for the icon-only trigger', () => {
      const onClick = vi.fn();
      render(
        <Button.Icon label="Close" onClick={onClick}>
          <svg aria-hidden />
        </Button.Icon>,
      );
      const button = screen.getByRole('button', { name: 'Close' });
      expect(button.tagName).toBe('BUTTON');
      fireEvent.click(button);
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('disables the same way as the root button', () => {
      render(<Button.Icon label="Close" disabled><svg aria-hidden /></Button.Icon>);
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    });
  });
});

describe('Button icon position', () => {
  it('follows child order and has no iconPosition prop', () => {
    render(<Button><span data-testid="icon" />Label</Button>);
    const button = screen.getByRole('button');
    expect(button.firstElementChild?.getAttribute('data-testid')).toBe('icon');
    expect(button.className).not.toContain('flex-row-reverse');
  });
});
