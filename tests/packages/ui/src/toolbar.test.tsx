import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Toolbar } from '@lumacast/ui';

afterEach(cleanup);

describe('Toolbar', () => {
  it('is a named toolbar', () => {
    render(<Toolbar label="Actions">x</Toolbar>);
    expect(screen.getByRole('toolbar', { name: 'Actions' })).toBeTruthy();
  });

  it('composes shared Buttons into one roving focus sequence', async () => {
    const onBack = vi.fn();
    render(
      <Toolbar label="Actions">
        <Toolbar.Button icon label="Back" onClick={onBack}>B</Toolbar.Button>
        <Toolbar.Button onClick={() => {}}>Next</Toolbar.Button>
      </Toolbar>,
    );

    const back = screen.getByRole('button', { name: 'Back' });
    const next = screen.getByRole('button', { name: 'Next' });
    expect(back.tabIndex).toBe(0);
    expect(next.tabIndex).toBe(-1);

    back.focus();
    fireEvent.keyDown(back, { key: 'ArrowRight' });
    await act(async () => {});
    expect(next).toHaveFocus();

    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('skips native-disabled shared Buttons while roving', async () => {
    render(
      <Toolbar label="Actions">
        <Toolbar.Button>First</Toolbar.Button>
        <Toolbar.Button disabled>Unavailable</Toolbar.Button>
        <Toolbar.Button>Last</Toolbar.Button>
      </Toolbar>,
    );

    const first = screen.getByRole('button', { name: 'First' });
    const unavailable = screen.getByRole('button', { name: 'Unavailable' });
    const last = screen.getByRole('button', { name: 'Last' });
    expect(unavailable).toBeDisabled();
    expect(unavailable.tabIndex).toBe(-1);

    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    await act(async () => {});
    expect(last).toHaveFocus();
  });

  it('maps each size to one height', () => {
    const heights = { sm: 'h-toolbar-sm', md: 'h-toolbar-md', lg: 'h-toolbar-lg' } as const;
    for (const size of ['sm', 'md', 'lg'] as const) {
      const { unmount } = render(<Toolbar label="t" size={size}>x</Toolbar>);
      expect(screen.getByRole('toolbar').className).toContain(heights[size]);
      unmount();
    }
  });

  it('defaults to md plain; bordered adds a bottom border', () => {
    const { rerender } = render(<Toolbar label="t">x</Toolbar>);
    const bar = () => screen.getByRole('toolbar');
    expect(bar().className).toContain('h-toolbar-md');
    expect(bar().className).not.toContain('border-b');
    rerender(<Toolbar label="t" variant="bordered">x</Toolbar>);
    expect(bar().className).toContain('border-b');
  });

  it('floating reproduces the button-group pill and drops the fixed height', () => {
    render(<Toolbar label="t" variant="floating" size="lg">x</Toolbar>);
    const cls = screen.getByRole('toolbar').className;
    for (const c of ['p-1', 'gap-0.5', 'rounded-surface', 'border', 'bg-surface-floating', 'backdrop-blur-sm', 'shadow-popover']) {
      expect(cls).toContain(c);
    }
    expect(cls).not.toContain('h-toolbar-lg');
  });

  it('floating icon buttons use the lg Button size (28)', () => {
    render(<Toolbar label="t" variant="floating"><Toolbar.Button icon label="Add">+</Toolbar.Button></Toolbar>);
    expect(screen.getByRole('button', { name: 'Add' }).className).toContain('size-control-md');
  });

  it('Toolbar.Button follows the toolbar size: a small toolbar gives md, medium and large give lg', () => {
    const { rerender } = render(<Toolbar label="t" size="sm"><Toolbar.Button label="Go">Go</Toolbar.Button></Toolbar>);
    expect(screen.getByRole('button', { name: 'Go' }).className).toContain('h-control-sm');
    for (const size of ['md', 'lg'] as const) {
      rerender(<Toolbar label="t" size={size}><Toolbar.Button label="Go">Go</Toolbar.Button></Toolbar>);
      const className = screen.getByRole('button', { name: 'Go' }).className;
      expect(className).toContain('h-control-md');
      expect(className).not.toContain('h-control-sm');
    }
    rerender(<Toolbar label="t" size="lg"><Toolbar.Button label="Go" size="sm">Go</Toolbar.Button></Toolbar>);
    expect(screen.getByRole('button', { name: 'Go' }).className).toContain('h-button-sm');
  });

  it('flush drops the inline padding', () => {
    const { rerender } = render(<Toolbar label="t">x</Toolbar>);
    expect(screen.getByRole('toolbar').className).toContain('px-3');
    rerender(<Toolbar label="t" inset="flush">x</Toolbar>);
    expect(screen.getByRole('toolbar').className).not.toContain('px-3');
  });

  it('opts direct buttons into equal width while preserving their size and disabled state', () => {
    const buttons = <>
      <Toolbar.Button icon label="Clear media"><svg aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Button icon label="Clear audio" disabled><svg aria-hidden="true" /></Toolbar.Button>
    </>;
    const { rerender } = render(<Toolbar size="sm" label="Clear layers">{buttons}</Toolbar>);
    expect(screen.getByRole('toolbar')).not.toHaveClass('[&>button]:flex-1');

    rerender(<Toolbar size="sm" label="Clear layers" distribution="equal">{buttons}</Toolbar>);
    expect(screen.getByRole('toolbar')).toHaveClass('w-full', '[&>button]:flex-1', '[&>button]:min-w-0');
    expect(screen.getByRole('button', { name: 'Clear media' })).toHaveClass('size-control-sm', 'justify-center');
    expect(screen.getByRole('button', { name: 'Clear audio' })).toBeDisabled();
  });

  it('flush and equal together make the buttons edge-to-edge cells and the separator a full-height hairline', () => {
    const buttons = <>
      <Toolbar.Button icon label="Clear media"><svg aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Separator />
      <Toolbar.Button icon label="Clear audio"><svg aria-hidden="true" /></Toolbar.Button>
    </>;
    const { rerender } = render(<Toolbar size="sm" label="Clear layers" distribution="equal">{buttons}</Toolbar>);
    expect(screen.getByRole('toolbar')).not.toHaveClass('gap-0', '[&>button]:h-full', '[&>button]:rounded-none');
    expect(screen.getByRole('separator')).toHaveClass('h-icon-lg');

    rerender(<Toolbar size="sm" label="Clear layers" inset="flush" distribution="equal">{buttons}</Toolbar>);
    expect(screen.getByRole('toolbar')).toHaveClass('gap-0', '[&>button]:h-full', '[&>button]:rounded-none', '[&>button]:flex-1');
    expect(screen.getByRole('toolbar').className).not.toContain('px-3');
    expect(screen.getByRole('separator')).toHaveClass('h-full', 'w-px');
  });

  it('can accent enabled icon glyphs while keeping unavailable icons and text buttons neutral', () => {
    const buttons = <>
      <Toolbar.Button icon variant="ghost" label="Clear media"><svg aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Button icon variant="ghost" label="Clear audio" disabled><svg aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Button icon variant="ghost" label="Clear overlays" loading><svg aria-hidden="true" /></Toolbar.Button>
      <Toolbar.Button>Details</Toolbar.Button>
    </>;
    const { rerender } = render(<Toolbar label="Clear layers">{buttons}</Toolbar>);
    const media = screen.getByRole('button', { name: 'Clear media' });
    expect(media).not.toHaveClass('[&>svg]:text-brand');

    rerender(<Toolbar label="Clear layers" iconTone="brand">{buttons}</Toolbar>);
    expect(media).toHaveClass('[&>svg]:text-brand', 'bg-transparent');
    for (const name of ['Clear audio', 'Clear overlays', 'Details']) {
      expect(screen.getByRole('button', { name })).not.toHaveClass('[&>svg]:text-brand');
    }
  });

  it('places start, center and end segments', () => {
    render(
      <Toolbar label="t">
        <Toolbar.Start>s</Toolbar.Start>
        <Toolbar.Center>c</Toolbar.Center>
        <Toolbar.End>e</Toolbar.End>
      </Toolbar>,
    );
    expect(screen.getByText('s').className).toContain('justify-start');
    expect(screen.getByText('c').className).toContain('justify-center');
    expect(screen.getByText('e').className).toContain('justify-end');
  });

  it('groups are marked and carry the adjacent-group rule, so no manual separators are needed', () => {
    render(
      <Toolbar label="t">
        <Toolbar.Group label="One">a</Toolbar.Group>
        <Toolbar.Group label="Two">b</Toolbar.Group>
      </Toolbar>,
    );
    const groups = screen.getAllByRole('group');
    expect(groups).toHaveLength(2);
    for (const g of groups) {
      expect(g.hasAttribute('data-toolbar-group')).toBe(true);
      expect(g.className).toContain('[[data-toolbar-group]+&]:border-l');
    }
  });

  it('renders a separator and an aria-hidden spacer', () => {
    const { container } = render(
      <Toolbar label="t">
        <Toolbar.Separator />
        <Toolbar.Spacer />
      </Toolbar>,
    );
    expect(screen.getByRole('separator')).toBeTruthy();
    expect(container.querySelector('[aria-hidden="true"].flex-1')).not.toBeNull();
  });

  it('plain is transparent; surface and bordered paint bg-secondary', () => {
    const bar = () => screen.getByRole('toolbar');
    const { rerender } = render(<Toolbar label="t">x</Toolbar>);
    expect(bar().className).not.toContain('bg-secondary');
    rerender(<Toolbar label="t" variant="surface">x</Toolbar>);
    expect(bar().className).toContain('bg-secondary');
    expect(bar().className).not.toContain('border-b');
    rerender(<Toolbar label="t" variant="bordered">x</Toolbar>);
    expect(bar().className).toContain('bg-secondary');
    expect(bar().className).toContain('border-b');
  });
});
