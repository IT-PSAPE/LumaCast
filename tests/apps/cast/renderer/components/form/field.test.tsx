import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FieldInput } from '../../../../../../apps/cast/renderer/components/form/field';

// A stateful harness for the number field: stepping is only meaningful across
// more than one key press if the new value is fed back in as `value`, exactly
// as every real inspector consumer (shape-element-inspector.tsx etc.) does.
function ControlledNumberField(props: { initial: string; label?: string; min?: number; max?: number; onChange?: (v: string) => void }) {
  const [value, setValue] = useState(props.initial);
  return (
    <FieldInput
      type="number"
      label={props.label}
      min={props.min}
      max={props.max}
      value={value}
      onChange={(next) => {
        setValue(next);
        props.onChange?.(next);
      }}
    />
  );
}

afterEach(cleanup);

describe('Field.Input (text)', () => {
  it('associates a visible label with the control (getByLabelText)', () => {
    render(<FieldInput label="Name" value="Alice" onChange={vi.fn()} />);
    const input = screen.getByLabelText('Name') as HTMLInputElement;
    expect(input.value).toBe('Alice');
  });

  it('forwards every keystroke as the raw string', () => {
    const onChange = vi.fn();
    render(<FieldInput label="Name" value="Alice" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alicia' } });
    expect(onChange).toHaveBeenCalledWith('Alicia');
  });
});

describe('Field.Input (number)', () => {
  it('associates a visible label with the control', () => {
    render(<FieldInput type="number" label="Minutes" value="5" onChange={vi.fn()} />);
    const input = screen.getByLabelText('Minutes') as HTMLInputElement;
    expect(input.value).toBe('5');
  });

  it('exposes an aria-label for an icon-only field with no visible label', () => {
    render(<FieldInput type="number" ariaLabel="Font size" value="24" onChange={vi.fn()} />);
    expect(screen.getByLabelText('Font size')).not.toBeNull();
  });

  // Base UI's NumberField only reports a value change through `onValueChange` when
  // the typed text parses to a number. Partial/invalid text (a lone "-", "", a
  // trailing ".") never parses, so the raw-string contract depends on this
  // native-onChange hook, not the parsed bridge — this is the case that would
  // silently drop keystrokes if the bridge were the only path wired up.
  it('reports an unparseable in-progress edit as the exact raw text', () => {
    const onChange = vi.fn();
    render(<FieldInput type="number" label="Amount" value="5" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '-' } });
    expect(onChange).toHaveBeenCalledWith('-');
  });

  it('steps the value on ArrowUp/ArrowDown and reports the stepped string', () => {
    const onChange = vi.fn();
    render(<ControlledNumberField initial="5" label="Amount" onChange={onChange} />);
    const input = screen.getByLabelText('Amount');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith('6');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('5');
  });

  it('clamps stepping at the given max', () => {
    const onChange = vi.fn();
    render(<ControlledNumberField initial="59" label="Seconds" min={0} max={59} onChange={onChange} />);
    fireEvent.keyDown(screen.getByLabelText('Seconds'), { key: 'ArrowUp' });
    // Already at max: the stepped value is clamped back to the same text.
    expect(onChange).toHaveBeenLastCalledWith('59');
    expect((screen.getByLabelText('Seconds') as HTMLInputElement).value).toBe('59');
  });

  // The inline text editor's font-size field (inline-text-editor.tsx) handles
  // ArrowUp/ArrowDown/Enter itself and calls preventDefault(). the design system's
  // NumberField keydown handler bails out as soon as it sees the event already
  // marked defaultPrevented, so it must never also apply its own step.
  it('lets a consumer-supplied onKeyDown fully own Arrow keys (e.g. the inline text editor)', () => {
    const onChange = vi.fn();
    const onCustomStep = vi.fn();
    function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        onCustomStep(event.key);
      }
    }
    render(<FieldInput type="number" ariaLabel="Font size" value="24" onChange={onChange} onKeyDown={handleKeyDown} />);
    fireEvent.keyDown(screen.getByLabelText('Font size'), { key: 'ArrowUp' });
    expect(onCustomStep).toHaveBeenCalledWith('ArrowUp');
    expect(onChange).not.toHaveBeenCalled();
  });
});
