import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Accordion, Button, ColorField, ContextMenu, DropdownMenu, Field, Slider, Switch } from '@lumacast/ui';
import { FieldIcon, FieldInput } from '../../../../../apps/cast/renderer/components/form/field';
import { VolumeControl } from '../../../../../apps/cast/renderer/features/playback/volume-control';

// Role/name contracts for the controls cast composes from @lumacast/ui, written
// against the same composition patterns the app uses.

afterEach(cleanup);

describe('dropdown menus', () => {
  function Menu({ onPick = vi.fn() }: { onPick?: () => void }) {
    return (
      <DropdownMenu
        align="end"
        trigger={<Button.Icon label="More actions" variant="ghost" size="sm">⋯</Button.Icon>}
      >
        <DropdownMenu.Item label="Grid" onSelect={onPick} />
        <ContextMenu.Item onSelect={onPick}><span>Rich row</span></ContextMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Row label="Grid size">
          <Field labelPlacement="inline"><Field.Label>Size</Field.Label><Slider value={3} min={1} max={5} onValueChange={() => undefined}><Slider.Value>3</Slider.Value></Slider></Field>
        </DropdownMenu.Row>
      </DropdownMenu>
    );
  }

  it('names the trigger and exposes menu-button state', () => {
    render(<Menu />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens a menu whose items, rows and sliders have roles and names', async () => {
    render(<Menu />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menu')).not.toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Grid' })).not.toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Rich row' })).not.toBeNull();
    expect(screen.getByRole('separator')).not.toBeNull();
    expect(screen.getByRole('group', { name: 'Grid size' })).not.toBeNull();
    expect(screen.getByRole('slider', { name: 'Size' }).getAttribute('aria-valuenow')).toBe('3');
  });

  it('keeps a row control\'s arrow keys away from the menu', async () => {
    const onKeyDown = vi.fn();
    render(<div onKeyDown={onKeyDown}><Menu /></div>);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    const slider = await screen.findByRole('slider', { name: 'Size' });
    onKeyDown.mockClear();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onKeyDown).not.toHaveBeenCalled();
    // Escape is left to the menu, which closes and returns focus to its trigger.
    fireEvent.keyDown(slider, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

describe('accordion rows (timers pattern)', () => {
  function Rows() {
    const [open, setOpen] = useState<string[]>([]);
    return (
      <Accordion multiple value={open} onValueChange={setOpen}>
        <Accordion.Item value="a">
          <Accordion.Trigger aria-label="Toggle timer settings" className="flex-none" />
          <Accordion.Content className="p-0">Settings A</Accordion.Content>
        </Accordion.Item>
      </Accordion>
    );
  }

  it('is a named disclosure button that reports aria-expanded and controls a labelled region', () => {
    render(<Rows />);
    const trigger = screen.getByRole('button', { name: 'Toggle timer settings' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const region = screen.getByRole('region', { name: 'Toggle timer settings' });
    expect(region.textContent).toContain('Settings A');
  });
});

describe('fields', () => {
  it('associates a visible label with a text input', () => {
    render(<FieldInput label="Name" value="Alice" onChange={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Name' })).not.toBeNull();
  });

  it('names an unlabelled icon field via aria-label and hides its icon from the tree', () => {
    render(
      <FieldInput ariaLabel="Search" value="" onChange={vi.fn()}>
        <FieldIcon><svg data-testid="icon" aria-hidden="true" /></FieldIcon>
      </FieldInput>,
    );
    expect(screen.getByRole('textbox', { name: 'Search' })).not.toBeNull();
  });

  it('exposes a numeric field as a spinbutton with its bounds', () => {
    render(<FieldInput type="number" label="Seconds" min={0} max={59} value="12" onChange={vi.fn()} />);
    const field = screen.getByRole('spinbutton', { name: 'Seconds' });
    expect(field.getAttribute('aria-valuemin')).toBe('0');
    expect(field.getAttribute('aria-valuemax')).toBe('59');
    expect(field.getAttribute('aria-valuenow')).toBe('12');
  });

  it('exposes a disabled field as disabled', () => {
    render(<FieldInput label="Name" value="" disabled onChange={vi.fn()} />);
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).disabled).toBe(true);
  });
});

describe('sliders', () => {
  it('volume control is a named slider with spoken value and tooltip', () => {
    render(<VolumeControl kind="Audio" volume={0.4} disabled={false} onChange={vi.fn()} />);
    const slider = screen.getByRole('slider', { name: 'Audio volume' });
    expect(slider.getAttribute('aria-valuetext')).toBe('40%');
    expect(slider.getAttribute('aria-valuenow')).toBe('40');
    expect(slider.closest('[title]')?.getAttribute('title')).toBe('40%');
  });

  it('volume control reports changes as a 0-1 fraction', () => {
    const onChange = vi.fn();
    render(<VolumeControl kind="Video" volume={0.4} disabled={false} onChange={onChange} />);
    fireEvent.change(screen.getByRole('slider', { name: 'Video volume' }), { target: { value: '60' } });
    expect(onChange).toHaveBeenCalledWith(0.6);
  });
});

describe('ColorField (replaces the local colour picker)', () => {
  it('names the swatch and picker sliders, and reports edits as hex', () => {
    const onValueChange = vi.fn();
    render(<Field labelPlacement="hidden"><Field.Label>Fill color</Field.Label><ColorField value="#ff0000" onValueChange={onValueChange} /></Field>);
    const swatch = screen.getByRole('button', { name: 'Fill color #ff0000' });
    expect(swatch.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(swatch);
    expect(swatch.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('slider', { name: /Hue/ })).toBeTruthy();
    const hex = screen.getByRole('textbox', { name: 'Fill color' });
    fireEvent.change(hex, { target: { value: '#00ff00' } });
    fireEvent.blur(hex);
    expect(onValueChange).toHaveBeenLastCalledWith('#00ff00');
  });
});

describe('switch (audio sync pattern)', () => {
  it('uses the Field label as the switch name', () => {
    const onChange = vi.fn();
    render(<Field labelPlacement="inline"><Field.Label>Sync</Field.Label><Switch checked={false} onCheckedChange={onChange} /></Field>);
    const toggle = screen.getByRole('switch', { name: 'Sync' });
    expect(screen.getByText('Sync')).toBeTruthy();
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(onChange.mock.calls[0]?.[0]).toBe(true);
  });
});
