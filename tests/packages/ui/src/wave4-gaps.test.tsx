import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  Accordion, Checkbox, ColorField, Field, Input, Label, ListRow, NumberField, ScrollArea, Slider, Switch, TextField, Textarea, Tile,
} from '@lumacast/ui';
import { a11yViolations } from './a11y';
import './test-overlay-stack';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.getElementById('overlay-root')?.remove();
  Reflect.deleteProperty(window, 'EyeDropper');
});

describe('Accordion keepMounted and headerClassName', () => {
  it('unmounts collapsed content by default and keeps it mounted (hidden) with keepMounted', () => {
    render(
      <Accordion>
        <Accordion.Item value="a"><Accordion.Trigger>Plain</Accordion.Trigger><Accordion.Content><input aria-label="plain draft" /></Accordion.Content></Accordion.Item>
        <Accordion.Item value="b"><Accordion.Trigger>Kept</Accordion.Trigger><Accordion.Content keepMounted><input aria-label="kept draft" /></Accordion.Content></Accordion.Item>
      </Accordion>,
    );
    expect(screen.queryByLabelText('plain draft')).toBeNull();
    const kept = screen.getByLabelText('kept draft', { selector: 'input' });
    expect(kept.closest('[hidden]')).not.toBeNull();
    fireEvent.change(kept, { target: { value: '12:3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kept' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kept' }));
    expect((screen.getByLabelText('kept draft', { selector: 'input' }) as HTMLInputElement).value).toBe('12:3');
  });

  it('applies headerClassName to the heading around the trigger', () => {
    render(
      <Accordion>
        <Accordion.Item value="a"><Accordion.Trigger headerClassName="flex-none">Section</Accordion.Trigger><Accordion.Content>x</Accordion.Content></Accordion.Item>
      </Accordion>,
    );
    expect(screen.getByRole('heading').className).toContain('flex-none');
  });
});

describe('Textarea focus and blur', () => {
  it('reports onFocus and onBlur and still commits a deferred draft', () => {
    const onFocus = vi.fn();
    const onBlur = vi.fn();
    const onValueChange = vi.fn();
    render(<Field><Field.Label>Notes</Field.Label><Textarea value="a" onValueChange={onValueChange} commitOn="blur" onFocus={onFocus} onBlur={onBlur} /></Field>);
    const area = screen.getByRole('textbox', { name: 'Notes' });
    fireEvent.focus(area);
    expect(onFocus).toHaveBeenCalledTimes(1);
    fireEvent.change(area, { target: { value: 'ab' } });
    expect(onValueChange).not.toHaveBeenCalled();
    fireEvent.blur(area);
    expect(onValueChange).toHaveBeenCalledWith('ab');
    expect(onBlur).toHaveBeenCalledTimes(1);
  });
});

describe('Input bare variant', () => {
  it('drops the box visuals but keeps the accessible input', () => {
    const { container } = render(<Input chrome="none" aria-label="Rename" defaultValue="x" className="px-1" />);
    const input = screen.getByRole('textbox', { name: 'Rename' });
    expect(input.className).toContain('bg-transparent');
    expect(input.className).not.toMatch(/bg-tertiary|ring-brand|px-3/);
    expect(input.className).toContain('px-1');
    expect(a11yViolations(container)).toEqual([]);
  });
});

describe('ScrollArea viewport passthrough', () => {
  it('forwards role, key handling, data attributes and ref to the viewport', () => {
    const onKeyDown = vi.fn();
    let viewport: HTMLDivElement | null = null;
    render(
      <ScrollArea aria-label="Playlists" viewportRole="list" onViewportKeyDown={onKeyDown} viewportProps={{ 'data-shortcuts-scope': 'ignore' }} viewportRef={(node) => { viewport = node; }}>
        <p>Row</p>
      </ScrollArea>,
    );
    const list = screen.getByRole('list', { name: 'Playlists' });
    expect(list.getAttribute('data-shortcuts-scope')).toBe('ignore');
    expect(list).toBe(viewport);
    fireEvent.keyDown(screen.getByText('Row'), { key: 'ArrowDown' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});

describe('ListRow description and surface ref', () => {
  it('sets aria-describedby on the clickable surface and exposes it by ref', () => {
    let surface: HTMLElement | null = null;
    render(
      <>
        <span id="row-date">Mar 3</span>
        <ListRow as="button" aria-describedby="row-date" surfaceRef={(node) => { surface = node; }}>
          <ListRow.Content><Label.sm tone="primary">Stream</Label.sm></ListRow.Content>
        </ListRow>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Stream' });
    expect(button).toHaveAccessibleDescription('Mar 3');
    expect(surface).toBe(button);
  });
});

describe('Checkbox compact selection box', () => {
  it('hideLabel keeps the name but hides the text; data-* lands on the box', () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox label="Select sound Kick" hideLabel data-sound-selection="" checked={false} onCheckedChange={onCheckedChange} />);
    const box = screen.getByRole('checkbox', { name: 'Select sound Kick' });
    expect(box.hasAttribute('data-sound-selection')).toBe(true);
    expect(screen.getByText('Select sound Kick').className).toContain('sr-only');
    fireEvent.click(box);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it('accepts an aria-label when there is no label text', () => {
    render(<Checkbox aria-label="Select all" checked onCheckedChange={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: 'Select all' })).toHaveAttribute('aria-checked', 'true');
  });

  it('names and toggles the checkbox through a composed label', () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox checked={false} onCheckedChange={onCheckedChange} label={<span>Composer model <span>Free</span></span>} />);

    expect(screen.getByRole('checkbox', { name: 'Composer model Free' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Free'));
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });
});

describe('Tile click event', () => {
  it('passes the click event so modifier keys can drive range selection', () => {
    const onClick = vi.fn();
    render(<Tile onClick={onClick} aria-label="Photo"><Tile.Media><span /></Tile.Media></Tile>);
    fireEvent.click(screen.getByRole('button', { name: 'Photo' }), { shiftKey: true });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]?.[0]).toMatchObject({ shiftKey: true, metaKey: false });
  });
});

describe('Field sizes', () => {
  it('lg TextField and NumberField use the roomier 32px box with 12px text', () => {
    const { container } = render(
      <>
        <Field><Field.Label>Name</Field.Label><TextField size="lg" value="a" onValueChange={() => undefined} /></Field>
        <Field><Field.Label>Width</Field.Label><NumberField size="lg" value={4} onValueChange={() => undefined} /></Field>
      </>,
    );
    const boxes = Array.from(container.querySelectorAll('input')).map((input) => input.parentElement!);
    for (const box of boxes) {
      expect(box.className).toContain('min-h-control-lg');
      expect(box.className).toContain('text-body-sm');
      expect(box.className).not.toContain('text-label-sm');
    }
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: 'Width' })).toBeTruthy();
  });
});

describe('Switch label with a shorter inline label', () => {
  it('speaks the label while showing the inline text', () => {
    render(<Field><Field.Label>Sync</Field.Label><Switch checked={false} onCheckedChange={() => undefined} /></Field>);
    expect(screen.getByRole('switch', { name: 'Sync' })).toBeTruthy();
    expect(screen.getByText('Sync')).toBeTruthy();
  });
});

function stubAreaGeometry() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => ({}),
  } as DOMRect);
  for (const name of ['setPointerCapture', 'releasePointerCapture'] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: vi.fn() });
  }
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => true });
}

describe('Slider overlay scrubber', () => {
  beforeEach(stubAreaGeometry);

  function Scrubber({ onStart, onEnd, onCommit }: { onStart?: () => void; onEnd?: () => void; onCommit?: (v: number) => void }) {
    const [value, setValue] = useState(2);
    return (
      <div className="relative h-16">
        <Field labelPlacement="hidden"><Field.Label>Audio scrubber</Field.Label><Slider overlay value={value} min={0} max={10} step={0.01} onValueChange={setValue} onCommit={onCommit} onScrubStart={onStart} onScrubEnd={onEnd} /></Field>
      </div>
    );
  }

  it('is a named slider with native-style keys and no visible track', () => {
    const { container } = render(<Scrubber />);
    const slider = screen.getByRole('slider', { name: 'Audio scrubber' });
    expect(slider).toHaveAttribute('aria-valuenow', '2');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider).toHaveAttribute('aria-valuenow', '2.01');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuenow', '10');
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(slider).toHaveAttribute('aria-valuenow', '0');
    expect(container.querySelector('[data-index]')?.className ?? '').not.toContain('bg-brand');
    expect(a11yViolations(container)).toEqual([]);
  });

  it('seeks on pointer position, reports scrub start once and end once, and commits', () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onCommit = vi.fn();
    const { container } = render(<Scrubber onStart={onStart} onEnd={onEnd} onCommit={onCommit} />);
    const slider = screen.getByRole('slider', { name: 'Audio scrubber' });
    const control = container.querySelector('.cursor-crosshair') as HTMLElement;
    fireEvent.pointerDown(control, { pointerId: 1, isPrimary: true, button: 0, clientX: 50, clientY: 5 });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(slider).toHaveAttribute('aria-valuenow', '5');
    fireEvent.pointerMove(control, { pointerId: 1, isPrimary: true, buttons: 1, clientX: 75, clientY: 5 });
    expect(slider).toHaveAttribute('aria-valuenow', '7.5');
    fireEvent.pointerUp(control, { pointerId: 1, isPrimary: true, button: 0, clientX: 75, clientY: 5 });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(7.5);
    fireEvent.pointerCancel(control, { pointerId: 1 });
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('does not start a scrub when disabled', () => {
    const onStart = vi.fn();
    const { container } = render(<Field labelPlacement="hidden"><Field.Label>Audio scrubber</Field.Label><Slider overlay disabled value={1} onValueChange={() => undefined} onScrubStart={onStart} /></Field>);
    const control = container.querySelector('.cursor-crosshair') as HTMLElement;
    fireEvent.pointerDown(control, { pointerId: 1, isPrimary: true, button: 0, clientX: 50, clientY: 5 });
    expect(onStart).not.toHaveBeenCalled();
  });
});

describe('ColorField built-in picker', () => {
  beforeEach(stubAreaGeometry);

  function Harness({ initial = '#ff0000', onChange, ...props }: { initial?: string; onChange?: (v: string) => void } & Partial<React.ComponentProps<typeof ColorField>>) {
    const [value, setValue] = useState(initial);
    return (
      <>
        <Field><Field.Label>Fill</Field.Label><ColorField value={value} onValueChange={(next) => { setValue(next); onChange?.(next); }} {...props} /></Field>
        <button type="button">after</button>
      </>
    );
  }

  it('makes the swatch a popup button that opens a labelled picker with area, hue, opacity and hex', async () => {
    render(<Harness />);
    const swatch = screen.getByRole('button', { name: 'Fill #ff0000' });
    expect(swatch).toHaveAttribute('aria-haspopup', 'dialog');
    expect(swatch).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(swatch);
    const group = await screen.findByRole('group', { name: 'Colour picker' });
    expect(swatch).toHaveAttribute('aria-expanded', 'true');
    expect(group.querySelector('[role="slider"][aria-label="Saturation and brightness"]')).not.toBeNull();
    expect(screen.getByRole('slider', { name: 'Hue' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Opacity' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Hex' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pick colour from screen' })).toBeNull();
  });

  it('moves focus into the colour area and drives it with the arrow keys', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    const area = await screen.findByRole('slider', { name: 'Saturation and brightness' });
    expect(document.activeElement).toBe(area);
    expect(area).toHaveAttribute('aria-valuetext', 'Saturation 100 percent, brightness 100 percent');
    fireEvent.keyDown(area, { key: 'ArrowLeft', shiftKey: true });
    expect(area).toHaveAttribute('aria-valuetext', 'Saturation 90 percent, brightness 100 percent');
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(area, { key: 'ArrowDown', shiftKey: true });
    expect(area).toHaveAttribute('aria-valuetext', 'Saturation 90 percent, brightness 90 percent');
    fireEvent.keyDown(area, { key: 'Home' });
    expect(area).toHaveAttribute('aria-valuetext', 'Saturation 0 percent, brightness 90 percent');
    const [, grey] = /^#(..)(..)(..)$/.exec(onChange.mock.lastCall![0] as string)!;
    expect(onChange.mock.lastCall![0]).toBe(`#${grey}${grey}${grey}`);
    expect(screen.getByRole('button', { name: `Fill #${grey}${grey}${grey}` })).toBeTruthy();
  });

  it('picks by pointer on the area and keeps the hue when dragged to grey', async () => {
    const onChange = vi.fn();
    render(<Harness initial="#00ff00" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #00ff00' }));
    const area = await screen.findByRole('slider', { name: 'Saturation and brightness' });
    fireEvent.pointerDown(area, { pointerId: 1, button: 0, clientX: 100, clientY: 50 });
    expect(onChange).toHaveBeenLastCalledWith('#008000');
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 0, clientY: 50 });
    expect(onChange).toHaveBeenLastCalledWith('#808080');
    // The hue survives a pass through grey.
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 100, clientY: 0 });
    expect(onChange).toHaveBeenLastCalledWith('#00ff00');
    expect(screen.getByRole('button', { name: 'Fill #00ff00' })).toBeTruthy();
    fireEvent.pointerUp(area, { pointerId: 1 });
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 0, clientY: 100 });
    expect(onChange).toHaveBeenLastCalledWith('#00ff00');
  });

  it('changes hue and opacity with the sliders and preserves alpha as an 8-digit hex', async () => {
    const onChange = vi.fn();
    render(<Harness initial="#ff0000" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    const hue = await screen.findByRole('slider', { name: 'Hue' });
    fireEvent.keyDown(hue, { key: 'ArrowRight', shiftKey: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall![0]).toMatch(/^#ff[0-9a-f]{2}00$/);
    expect(onChange.mock.lastCall![0]).not.toBe('#ff0000');
    const opacity = screen.getByRole('slider', { name: 'Opacity' });
    expect(opacity).toHaveAttribute('aria-valuenow', '1');
    fireEvent.keyDown(opacity, { key: 'Home' });
    expect(onChange.mock.lastCall![0]).toMatch(/^#ff[0-9a-f]{2}0000$/);
  });

  it('omits the opacity slider without alpha and never emits an alpha suffix', async () => {
    const onChange = vi.fn();
    render(<Harness allowAlpha={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    expect(screen.queryByRole('slider', { name: 'Opacity' })).toBeNull();
    const area = await screen.findByRole('slider', { name: 'Saturation and brightness' });
    fireEvent.keyDown(area, { key: 'ArrowDown' });
    for (const [value] of onChange.mock.calls) expect(value).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('commits a typed hex from the picker, reverts an invalid one, and follows external edits', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    const hex = await screen.findByRole('textbox', { name: 'Hex' });
    fireEvent.change(hex, { target: { value: '#00f' } });
    fireEvent.blur(hex);
    expect(onChange).toHaveBeenLastCalledWith('#0000ff');
    expect(screen.getByRole('button', { name: 'Fill #0000ff' })).toBeTruthy();
    const again = screen.getByRole('textbox', { name: 'Hex' });
    fireEvent.change(again, { target: { value: 'nope' } });
    fireEvent.blur(again);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('textbox', { name: 'Hex' }) as HTMLInputElement).value).toBe('#0000ff');
  });

  it('closes on Escape and returns focus to the swatch', async () => {
    render(<Harness />);
    const swatch = screen.getByRole('button', { name: 'Fill #ff0000' });
    fireEvent.click(swatch);
    const area = await screen.findByRole('slider', { name: 'Saturation and brightness' });
    fireEvent.keyDown(area, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Colour picker' })).toBeNull());
    expect(swatch).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(swatch);
  });

  it('closes when the field is disabled and stays closed when re-enabled', async () => {
    const { rerender } = render(<Harness />);
    const swatch = screen.getByRole('button', { name: /^Fill #/ });
    fireEvent.click(swatch);
    expect(await screen.findByRole('slider', { name: 'Saturation and brightness' })).toBeInTheDocument();
    expect(swatch).toHaveAttribute('aria-expanded', 'true');

    rerender(<Harness disabled />);
    expect(swatch).toBeDisabled();
    expect(swatch).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Colour picker' })).toBeNull());

    rerender(<Harness />);
    expect(swatch).not.toBeDisabled();
    expect(swatch).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows an eyedropper only where the EyeDropper API exists and applies its colour', async () => {
    (window as unknown as { EyeDropper: unknown }).EyeDropper = class {
      open() { return Promise.resolve({ sRGBHex: '#123456' }); }
    };
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pick colour from screen' }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('#123456'));
  });

  it('ignores a dismissed eyedropper', async () => {
    (window as unknown as { EyeDropper: unknown }).EyeDropper = class {
      open() { return Promise.reject(new DOMException('aborted', 'AbortError')); }
    };
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Pick colour from screen' })); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('picker={false} keeps the swatch an inert preview; a custom node replaces the built-in', async () => {
    const { rerender } = render(<Field><Field.Label>Fill</Field.Label><ColorField value="#112233" onValueChange={() => undefined} picker={false} /></Field>);
    expect(screen.getByRole('img', { name: 'Fill #112233' })).toBeTruthy();
    rerender(<Field><Field.Label>Fill</Field.Label><ColorField value="#112233" onValueChange={() => undefined} picker={<p>Custom</p>} /></Field>);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #112233' }));
    expect(await screen.findByText('Custom')).toBeTruthy();
    expect(screen.queryByRole('slider', { name: 'Hue' })).toBeNull();
  });

  it('works without the hex input (swatch only)', async () => {
    render(<Harness showInput={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill #ff0000' }));
    expect(await screen.findByRole('slider', { name: 'Hue' })).toBeTruthy();
    expect(screen.queryAllByRole('textbox', { name: 'Fill' })).toHaveLength(0);
  });
});

