import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  Accordion, useAccordionItem, ColorField, ConfirmProvider, EmptyState, Field, Progress, Separator, Spinner, Tooltip, TooltipProvider,
  OverlayStackProvider, normalizeHex, useConfirm, useOverlayStackEntry,
} from '@lumacast/ui';
import { STATIC_OVERLAY_Z_INDEX, useToastZIndex } from '../../../../packages/ui/src/overlay';
import { a11yViolations } from './a11y';
import './test-overlay-stack';

afterEach(() => {
  cleanup();
  document.getElementById('overlay-root')?.remove();
});

describe('Accordion', () => {
  const ui = (props = {}) => (
    <Accordion {...props}>
      <Accordion.Item value="a"><Accordion.Header>First</Accordion.Header><Accordion.Panel>Alpha body</Accordion.Panel></Accordion.Item>
      <Accordion.Item value="b"><Accordion.Header>Second</Accordion.Header><Accordion.Panel>Beta body</Accordion.Panel></Accordion.Item>
    </Accordion>
  );

  it('toggles a section via its trigger and reports aria-expanded', () => {
    const { container } = render(ui());
    const trigger = screen.getByRole('button', { name: 'First' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(a11yViolations(container)).toEqual([]);
  });

  it('is controlled: emits the next open set', () => {
    const onValueChange = vi.fn();
    render(ui({ value: ['a'], onValueChange }));
    expect(screen.getByRole('button', { name: 'First' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Second' }));
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange.mock.calls[0]![0]).toEqual(expect.arrayContaining(['b']));
  });
});

describe('ColorField', () => {
  it('normalizeHex canonicalises and rejects', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex('ff00ff80')).toBe('#ff00ff80');
    expect(normalizeHex('ff00ff80', false)).toBeNull();
    expect(normalizeHex('xyz')).toBeNull();
    expect(normalizeHex('#12345')).toBeNull();
  });

  it('commits a typed hex on blur, preserving alpha, and names the swatch', () => {
    const onValueChange = vi.fn();
    const { container } = render(<Field><Field.Label>Fill</Field.Label><ColorField value="#112233cc" onValueChange={onValueChange} /></Field>);
    expect(screen.getByRole('button', { name: 'Fill #112233cc' })).toBeTruthy();
    const input = screen.getByRole('textbox', { name: 'Fill' });
    fireEvent.change(input, { target: { value: '#445566' } });
    fireEvent.blur(input);
    expect(onValueChange).toHaveBeenCalledWith('#445566cc');
    expect(a11yViolations(container)).toEqual([]);
  });

  it('reverts an invalid draft without emitting', () => {
    const onValueChange = vi.fn();
    render(<Field><Field.Label>Fill</Field.Label><ColorField value="#112233" onValueChange={onValueChange} /></Field>);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'nope' } });
    fireEvent.blur(input);
    expect(onValueChange).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('#112233');
  });
});

describe('ConfirmProvider', () => {
  function Harness({ onResult }: { onResult: (v: boolean) => void }) {
    const confirm = useConfirm();
    return <button onClick={() => void confirm({ title: 'Delete?', confirmLabel: 'Delete', tone: 'danger' }).then(onResult)}>ask</button>;
  }

  it('resolves true on confirm and false on cancel', async () => {
    const onResult = vi.fn();
    render(<ConfirmProvider><Harness onResult={onResult} /></ConfirmProvider>);
    fireEvent.click(screen.getByText('ask'));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    expect(onResult).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByText('ask'));
    await screen.findByRole('alertdialog');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(onResult).toHaveBeenLastCalledWith(false);
  });

  it('useConfirm throws outside a provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Harness onResult={() => {}} />)).toThrow(/ConfirmProvider/);
    spy.mockRestore();
  });
});

describe('EmptyState', () => {
  it('renders its slots', () => {
    render(
      <EmptyState.Root>
        <EmptyState.Icon data-testid="i">i</EmptyState.Icon>
        <EmptyState.Title>Nothing here</EmptyState.Title>
        <EmptyState.Description>Add something</EmptyState.Description>
        <EmptyState.Action><button>Add</button></EmptyState.Action>
      </EmptyState.Root>,
    );
    expect(screen.getByText('Nothing here')).toBeTruthy();
    expect(screen.getByText('Add something')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  });
});

describe('Progress', () => {
  it('exposes determinate values clamped to the range', () => {
    render(<Progress value={150} max={100} label="Export"><Progress.Value /></Progress>);
    const bar = screen.getByRole('progressbar', { name: 'Export' });
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(screen.getByText('100%')).toBeTruthy();
  });

  it('is indeterminate without a value', () => {
    render(<Progress label="Loading"><Progress.Value /></Progress>);
    const bar = screen.getByRole('progressbar', { name: 'Loading' });
    expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    expect(screen.queryByText('%')).toBeNull();
  });
});

describe('Separator', () => {
  it('is a separator with orientation', () => {
    render(<Separator orientation="vertical" />);
    expect(screen.getByRole('separator').getAttribute('aria-orientation')).toBe('vertical');
  });

  it('a labelled horizontal separator is presentational and shows the label', () => {
    render(<Separator label="or" />);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getByText('or')).toBeTruthy();
  });
});

describe('Spinner', () => {
  it('is hidden without a label and a status with one', () => {
    const { container, rerender } = render(<Spinner />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<Spinner label="Saving" />);
    expect(screen.getByRole('status', { name: 'Saving' })).toBeTruthy();
  });
});

describe('Tooltip', () => {
  it('returns the trigger untouched when content is empty or disabled', () => {
    const { container } = render(<><Tooltip content=""><button>a</button></Tooltip><Tooltip content="x" disabled><button>b</button></Tooltip></>);
    expect(container.querySelectorAll('button')).toHaveLength(2);
    expect(container.querySelector('[data-popup-open]')).toBeNull();
  });

  it('shows the content on focus', async () => {
    render(<TooltipProvider delay={0}><Tooltip content="Helpful"><button>trigger</button></Tooltip></TooltipProvider>);
    await act(async () => { screen.getByRole('button', { name: 'trigger' }).focus(); });
    const tip = await screen.findByText('Helpful');
    expect(tip).toBeTruthy();
  });
});

describe('overlay stack', () => {
  function Entry({ label, open }: { label: string; open: boolean }) {
    const { zIndex, isTopmost } = useOverlayStackEntry(open, 'modal');
    return <i data-testid={label} data-z={zIndex} data-top={String(isTopmost)} />;
  }
  function Toast() {
    return <b data-testid="toast" data-z={useToastZIndex()} />;
  }

  it('falls back to the static ladder without a provider', () => {
    render(<><Entry label="a" open /><Toast /></>);
    expect(screen.getByTestId('a').dataset.z).toBe(String(STATIC_OVERLAY_Z_INDEX.modal));
    expect(screen.getByTestId('a').dataset.top).toBe('true');
    expect(Number(screen.getByTestId('toast').dataset.z)).toBeGreaterThan(STATIC_OVERLAY_Z_INDEX.tooltip);
  });

  it('orders overlays by open order and keeps only the latest topmost', () => {
    const ui = (b: boolean) => (
      <OverlayStackProvider baseZIndex={100}>
        <Entry label="a" open />
        <Entry label="b" open={b} />
        <Toast />
      </OverlayStackProvider>
    );
    const { rerender } = render(ui(false));
    expect(screen.getByTestId('a').dataset.top).toBe('true');
    rerender(ui(true));
    const za = Number(screen.getByTestId('a').dataset.z);
    const zb = Number(screen.getByTestId('b').dataset.z);
    expect(zb).toBeGreaterThan(za);
    expect(screen.getByTestId('a').dataset.top).toBe('false');
    expect(screen.getByTestId('b').dataset.top).toBe('true');
    expect(Number(screen.getByTestId('toast').dataset.z)).toBeGreaterThan(zb);
    rerender(ui(false));
    expect(screen.getByTestId('a').dataset.top).toBe('true');
  });
});

describe('a11yViolations helper', () => {
  it('flags unnamed controls and dangling references', () => {
    const { container } = render(<div><button /><input aria-describedby="nope" aria-label="x" /></div>);
    const v = a11yViolations(container);
    expect(v.some((m) => m.includes('no accessible name'))).toBe(true);
    expect(v.some((m) => m.includes('missing element'))).toBe(true);
  });
});

describe('Button exports and theme tokens', () => {
  it('does not export the retired ReacstButton alias', async () => {
    const ui = await import('@lumacast/ui');
    expect('ReacstButton' in ui).toBe(false);
  });

  it('theme.css declares the new z-index, shadow and motion tokens and uses the z token', async () => {
    const fs = await import('node:fs');
    const css = fs.readFileSync('packages/ui/src/theme.css', 'utf8');
    for (const t of ['--z-overlay-root', '--shadow-popover', '--shadow-modal', '--motion-duration-base', '--motion-ease-standard']) {
      expect(css).toContain(`${t}:`);
    }
    expect(css).toMatch(/#overlay-root\s*{[^}]*z-index:\s*var\(--z-overlay-root/);
  });
});

describe('reduced motion', () => {
  it('theme.css stops chrome animation and transitions under prefers-reduced-motion', async () => {
    const fs = await import('node:fs');
    const css = fs.readFileSync('packages/ui/src/theme.css', 'utf8');
    const block = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)\n}/.exec(css)?.[1] ?? '';
    expect(block).toMatch(/animation-duration:\s*0\.01ms\s*!important/);
    expect(block).toMatch(/transition-duration:\s*0\.01ms\s*!important/);
  });
});

describe('Accordion composable API', () => {
  it('Trigger/Content render a custom header row with siblings outside the button', () => {
    const onRename = vi.fn();
    const { container } = render(
      <Accordion>
        <Accordion.Item value="t">
          <div className="flex">
            <Accordion.Trigger>Timer one</Accordion.Trigger>
            <button type="button" onClick={onRename}>Rename</button>
          </div>
          <Accordion.Content>Timer body</Accordion.Content>
        </Accordion.Item>
      </Accordion>,
    );
    const trigger = screen.getByRole('button', { name: 'Timer one' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onRename).toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(a11yViolations(container)).toEqual([]);
  });

  it('Header composes title content and actions into separate regions', () => {
    const onAction = vi.fn();
    render(
      <Accordion>
        <Accordion.Item value="a">
          <Accordion.Header>
            <span>Advanced settings</span>
            <Accordion.Actions><button type="button" onClick={onAction}>Reset</button></Accordion.Actions>
          </Accordion.Header>
          <Accordion.Panel>Settings</Accordion.Panel>
        </Accordion.Item>
      </Accordion>,
    );
    const trigger = screen.getByRole('button', { name: 'Advanced settings' });
    const reset = screen.getByRole('button', { name: 'Reset' });
    expect(reset.closest('[aria-expanded]')).toBeNull();
    fireEvent.click(reset);
    expect(onAction).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('useAccordionItem reports open/disabled/value and throws outside an item', () => {
    function Probe() {
      const { open, value, disabled } = useAccordionItem();
      return <span data-testid="probe">{`${value}:${open}:${disabled}`}</span>;
    }
    render(
      <Accordion defaultValue={['a']}>
        <Accordion.Item value="a"><Accordion.Trigger>A</Accordion.Trigger><Probe /></Accordion.Item>
        <Accordion.Item value="b" disabled><Accordion.Trigger>B</Accordion.Trigger><Probe /></Accordion.Item>
      </Accordion>,
    );
    const probes = screen.getAllByTestId('probe').map((el) => el.textContent);
    expect(probes).toEqual(['a:true:false', 'b:false:true']);
    cleanup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow(/Accordion\.Item/);
    spy.mockRestore();
  });

  it('Trigger keeps its standard chevron and takes an aria-label without text content', () => {
    render(
      <Accordion>
        <Accordion.Item value="a"><Accordion.Trigger aria-label="Toggle section" /><Accordion.Content>x</Accordion.Content></Accordion.Item>
      </Accordion>,
    );
    const trigger = screen.getByRole('button', { name: 'Toggle section' });
    expect(trigger.querySelector('svg')).not.toBeNull();
  });
});
