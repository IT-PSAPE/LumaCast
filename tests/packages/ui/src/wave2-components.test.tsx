import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ColorSlider, Input, Rating, ScrollArea, Tally, Tile, Toggle } from '@lumacast/ui';
import { a11yViolations } from './a11y';

afterEach(cleanup);

describe('Toggle', () => {
  it('is a button exposing aria-pressed, uncontrolled by default', () => {
    const onPressedChange = vi.fn();
    const { container } = render(<Toggle aria-label="Mute" onPressedChange={onPressedChange}>M</Toggle>);
    const toggle = screen.getByRole('button', { name: 'Mute' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(onPressedChange).toHaveBeenCalledWith(true);
    expect(a11yViolations(container)).toEqual([]);
  });

  it('is controlled when `pressed` is supplied and blocks clicks while disabled', () => {
    const onPressedChange = vi.fn();
    const { rerender } = render(<Toggle pressed aria-label="Solo" onPressedChange={onPressedChange}>S</Toggle>);
    const toggle = screen.getByRole('button', { name: 'Solo' });
    fireEvent.click(toggle);
    expect(onPressedChange).toHaveBeenCalledWith(false);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    rerender(<Toggle pressed disabled aria-label="Solo" onPressedChange={onPressedChange}>S</Toggle>);
    onPressedChange.mockClear();
    fireEvent.click(toggle);
    expect(onPressedChange).not.toHaveBeenCalled();
  });
});

describe('Input', () => {
  it('forwards native props and the ref, and marks invalid', () => {
    const ref = { current: null as HTMLInputElement | null };
    const onChange = vi.fn();
    render(<Input ref={ref} aria-label="Name" invalid onChange={onChange} defaultValue="a" />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(ref.current).toBe(input);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(input, { target: { value: 'b' } });
    expect(onChange).toHaveBeenCalled();
  });

  it('supports disabled and is clean for a11y', () => {
    const { container } = render(<Input aria-label="Name" disabled />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
    expect(a11yViolations(container)).toEqual([]);
  });
});

describe('ScrollArea', () => {
  it('renders its content and names a scrollable region', () => {
    render(<ScrollArea aria-label="Log" className="h-10"><p>Row one</p></ScrollArea>);
    expect(screen.getByText('Row one')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Log' })).toBeTruthy();
  });

  it('has no region role without a label', () => {
    render(<ScrollArea orientation="both"><p>Row</p></ScrollArea>);
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('Tally', () => {
  it.each([
    ['live', 'Live'],
    ['recording', 'Rec'],
    ['preview', 'Preview'],
    ['idle', 'Off air'],
  ] as const)('state %s shows its text', (state, text) => {
    render(<Tally state={state} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('uses red for on-air states, green for preview, and allows a custom label', () => {
    const { rerender } = render(<Tally state="live" label="PGM" />);
    const chip = screen.getByText('PGM');
    expect(chip.className).toContain('bg-error-solid');
    rerender(<Tally state="preview" label="PVW" />);
    expect(screen.getByText('PVW').className).toContain('text-success');
    rerender(<Tally state="idle" />);
    expect(screen.getByText('Off air').className).not.toMatch(/error|success/);
  });
});

describe('Tile', () => {
  it('is a pressed-state button named by its caption; click selects', () => {
    const onClick = vi.fn();
    const { container } = render(
      <Tile selected onClick={onClick}>
        <Tile.Media aspect="4 / 3"><img alt="" src="x.png" /></Tile.Media>
        <Tile.Caption>IMG_0001</Tile.Caption>
      </Tile>,
    );
    const tile = screen.getByRole('button', { name: 'IMG_0001' });
    expect(tile).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(tile);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(a11yViolations(container)).toEqual([]);
  });

  it('renders overlays outside the card button so their clicks do not select', () => {
    const onClick = vi.fn();
    const onRate = vi.fn();
    render(
      <Tile onClick={onClick} aria-label="Photo 1">
        <Tile.Media><span /></Tile.Media>
        <Tile.Overlay><button type="button" onClick={onRate}>Flag</button></Tile.Overlay>
      </Tile>,
    );
    const flag = screen.getByRole('button', { name: 'Flag' });
    expect(flag.closest('button[aria-pressed]')).toBeNull();
    fireEvent.click(flag);
    expect(onRate).toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('blocks selection while disabled', () => {
    const onClick = vi.fn();
    render(<Tile disabled onClick={onClick} aria-label="Photo"><Tile.Media><span /></Tile.Media></Tile>);
    fireEvent.click(screen.getByRole('button', { name: 'Photo' }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('Rating', () => {
  it('is a radiogroup of five named radios with the value checked and one tab stop', () => {
    const { container } = render(<Rating label="Photo rating" defaultValue={3} />);
    expect(screen.getByRole('radiogroup', { name: 'Photo rating' })).toBeTruthy();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(radios[0]).toHaveAccessibleName('1 star');
    expect(radios[2]).toHaveAttribute('aria-checked', 'true');
    expect(radios.filter((radio) => radio.tabIndex === 0)).toEqual([radios[2]]);
    expect(a11yViolations(container)).toEqual([]);
  });

  it('first star is the tab stop when unrated', () => {
    render(<Rating label="r" />);
    expect(screen.getAllByRole('radio')[0]?.tabIndex).toBe(0);
  });

  it('arrow keys move focus and select; Home/End jump', () => {
    const onValueChange = vi.fn();
    render(<Rating label="r" defaultValue={2} onValueChange={onValueChange} />);
    const radios = screen.getAllByRole('radio');
    radios[1]?.focus();
    fireEvent.keyDown(radios[1]!, { key: 'ArrowRight' });
    expect(onValueChange).toHaveBeenLastCalledWith(3);
    expect(document.activeElement).toBe(radios[2]);
    fireEvent.keyDown(radios[2]!, { key: 'End' });
    expect(onValueChange).toHaveBeenLastCalledWith(5);
    fireEvent.keyDown(radios[4]!, { key: 'ArrowRight' });
    expect(onValueChange).toHaveBeenLastCalledWith(5);
    fireEvent.keyDown(radios[4]!, { key: 'Home' });
    expect(onValueChange).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(radios[0]!, { key: 'ArrowLeft' });
    expect(onValueChange).toHaveBeenLastCalledWith(1);
  });

  it('clicking the current star (or Delete) clears; allowClear=false keeps it', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(<Rating label="r" value={4} onValueChange={onValueChange} />);
    fireEvent.click(screen.getAllByRole('radio')[3]!);
    expect(onValueChange).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(screen.getAllByRole('radio')[3]!, { key: 'Delete' });
    expect(onValueChange).toHaveBeenLastCalledWith(0);
    rerender(<Rating label="r" value={4} allowClear={false} onValueChange={onValueChange} />);
    fireEvent.click(screen.getAllByRole('radio')[3]!);
    expect(onValueChange).toHaveBeenLastCalledWith(4);
  });

  it('is controlled: the checked radio follows `value`, not clicks', () => {
    render(<Rating label="r" value={2} />);
    fireEvent.click(screen.getAllByRole('radio')[4]!);
    expect(screen.getAllByRole('radio')[1]).toHaveAttribute('aria-checked', 'true');
  });

  it('ignores input when readOnly or disabled', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(<Rating label="r" value={2} readOnly onValueChange={onValueChange} />);
    fireEvent.click(screen.getAllByRole('radio')[4]!);
    fireEvent.keyDown(screen.getAllByRole('radio')[1]!, { key: 'ArrowRight' });
    rerender(<Rating label="r" value={2} disabled onValueChange={onValueChange} />);
    fireEvent.click(screen.getAllByRole('radio')[4]!);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('honours a custom max', () => {
    render(<Rating label="r" max={3} />);
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });

  it('works inside state', () => {
    function Harness() {
      const [v, setV] = useState(0);
      return <><Rating label="r" value={v} onValueChange={setV} /><output>{v}</output></>;
    }
    render(<Harness />);
    fireEvent.click(screen.getAllByRole('radio')[2]!);
    expect(screen.getByRole('status').textContent).toBe('3');
  });
});

describe('ColorSlider', () => {
  function hue(props = {}) {
    const onValueChange = vi.fn();
    const onCommit = vi.fn();
    const utils = render(<ColorSlider channel="hue" label="Hue" value={120} onValueChange={onValueChange} onCommit={onCommit} {...props} />);
    return { ...utils, onValueChange, onCommit };
  }

  it('exposes a named slider with degree value text', () => {
    const { container } = hue();
    const slider = screen.getByRole('slider', { name: 'Hue' });
    expect(slider).toHaveAttribute('min', '0');
    expect(slider).toHaveAttribute('max', '360');
    expect(slider).toHaveValue('120');
    expect(slider).toHaveAttribute('aria-valuetext', '120 degrees');
    expect(a11yViolations(container)).toEqual([]);
  });

  it('alpha ranges 0-1 and speaks a percentage', () => {
    render(<ColorSlider channel="alpha" label="Opacity" color="#ff0000" value={0.5} onValueChange={() => undefined} />);
    const slider = screen.getByRole('slider', { name: 'Opacity' });
    expect(slider).toHaveAttribute('max', '1');
    expect(slider).toHaveAttribute('aria-valuetext', '50 percent');
  });

  it('steps with the keyboard', () => {
    const { onValueChange } = hue();
    const slider = screen.getByRole('slider', { name: 'Hue' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onValueChange).toHaveBeenCalledWith(121);
  });

  it('does not change when disabled', () => {
    const { onValueChange } = hue({ disabled: true });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Hue' }), { key: 'ArrowRight' });
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
