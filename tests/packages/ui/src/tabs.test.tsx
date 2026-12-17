import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Tabs, Toolbar } from '@lumacast/ui';

afterEach(cleanup);

function Fixture() {
  return (
    <Tabs value="a" onValueChange={() => {}} aria-label="Root name" aria-describedby="hint">
      <Tabs.List aria-label="List">
        <Tabs.Tab value="a" aria-label="Tab A" aria-describedby="hint">A</Tabs.Tab>
        <Tabs.Tab value="b">B</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="a" aria-describedby="hint">Panel A</Tabs.Panel>
    </Tabs>
  );
}

describe('Tabs aria passthrough', () => {
  it('forwards aria props to root, tab and panel', () => {
    render(<Fixture />);
    expect(screen.getByRole('tab', { name: 'Tab A' }).getAttribute('aria-describedby')).toBe('hint');
    expect(screen.getByRole('tabpanel').getAttribute('aria-describedby')).toBe('hint');
    expect(document.querySelector('[aria-label="Root name"]')).not.toBeNull();
  });

  it('keeps the Base UI tab/panel pairing intact', () => {
    render(<Fixture />);
    const tab = screen.getByRole('tab', { name: 'Tab A' });
    const panel = screen.getByRole('tabpanel');
    expect(panel.id).toBeTruthy();
    expect(tab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
  });

  it('a caller aria-labelledby on the panel replaces the tab label', () => {
    render(
      <Tabs value="a" onValueChange={() => {}}>
        <Tabs.List aria-label="L"><Tabs.Tab value="a">A</Tabs.Tab></Tabs.List>
        <Tabs.Panel value="a" aria-labelledby="custom">P</Tabs.Panel>
      </Tabs>,
    );
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('custom');
  });

  it('lays out vertical tabs as a full-width side rail', () => {
    const { container } = render(
      <Tabs value="a" onValueChange={() => {}} orientation="vertical">
        <Tabs.List aria-label="Pages">
          <Tabs.Tab value="a">A</Tabs.Tab>
          <Tabs.Tab value="b">B</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a">Panel</Tabs.Panel>
      </Tabs>,
    );
    expect(container.firstElementChild?.className).toContain('flex-row');
    const list = screen.getByRole('tablist', { name: 'Pages' });
    expect(list.className).toContain('flex-col');
    expect(list.className).toContain('inset-shadow-[-1px_0_0');
    expect(screen.getByRole('tab', { name: 'A' }).className).toContain('w-full');
  });
});

describe('Tabs size', () => {
  const tabs = (size?: 'sm' | 'md') => (
    <Tabs value="a" onValueChange={() => {}} size={size}>
      <Tabs.List aria-label="L"><Tabs.Tab value="a">A</Tabs.Tab><Tabs.Tab value="b">B</Tabs.Tab></Tabs.List>
    </Tabs>
  );

  it('is small and underlined by default', () => {
    render(tabs());
    const tab = screen.getByRole('tab', { name: 'A' });
    expect(tab).toHaveClass('min-h-toolbar-sm', 'border-b-2');
  });

  it.each([
    ['sm', 'min-h-toolbar-sm'],
    ['md', 'min-h-toolbar-md'],
    ['lg', 'min-h-toolbar-md'],
  ] as const)('follows a %s toolbar', (size, expected) => {
    render(<Toolbar label="Row" size={size}>{tabs()}</Toolbar>);
    expect(screen.getByRole('tab', { name: 'A' })).toHaveClass(expected);
  });

  it('lets an explicit size win over the toolbar', () => {
    render(<Toolbar label="Row" size="lg">{tabs('sm')}</Toolbar>);
    expect(screen.getByRole('tab', { name: 'A' })).toHaveClass('min-h-toolbar-sm');
  });

  it('keeps arrow keys inside the tab list when it sits in a toolbar', async () => {
    render(<Toolbar label="Row" size="sm">{tabs()}<Toolbar.Button>First</Toolbar.Button><Toolbar.Button>Second</Toolbar.Button></Toolbar>);
    const first = screen.getByRole('tab', { name: 'A' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    await act(async () => {});
    expect(screen.getByRole('tab', { name: 'B' })).toHaveFocus();
  });
});

describe('Tabs.List rule', () => {
  it('draws its own rule, or sits on the one the row draws', () => {
    const list = (divided?: boolean) => (
      <Tabs value="a" onValueChange={() => {}}>
        <Tabs.List aria-label="L" divided={divided}><Tabs.Tab value="a">A</Tabs.Tab></Tabs.List>
      </Tabs>
    );
    const { rerender } = render(list());
    expect(screen.getByRole('tablist').className).toContain('inset-shadow-[0_-1px_0');
    rerender(list(false));
    expect(screen.getByRole('tablist').className).not.toContain('inset-shadow');
    expect(screen.getByRole('tablist')).toHaveClass('-mb-px', 'self-stretch');
  });
});
