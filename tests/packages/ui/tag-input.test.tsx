// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Field, TagInput } from '@lumacast/ui';

afterEach(cleanup);

function setup(initial: string[] = [], props: Partial<React.ComponentProps<typeof TagInput>> = {}, invalid = false) {
  const onChange = vi.fn();
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <Field invalid={invalid}>
        <Field.Label>Tags</Field.Label>
        <TagInput placeholder="Add tags" {...props} value={value} onValueChange={(next) => { onChange(next); setValue(next); }} />
        {invalid && <Field.Error>Too long</Field.Error>}
      </Field>
    );
  }
  render(<Harness />);
  return { onChange, input: screen.getByRole('textbox', { name: 'Tags' }) as HTMLInputElement };
}

function paste(input: HTMLElement, text: string) {
  const event = createEvent.paste(input, { clipboardData: { getData: () => text } });
  fireEvent(input, event);
  return event;
}

describe('TagInput', () => {
  it('adds what was typed on Enter, a comma and on leaving, without repeats', () => {
    const { input, onChange } = setup();
    fireEvent.change(input, { target: { value: ' worship ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'sunday' } });
    fireEvent.keyDown(input, { key: ',' });
    fireEvent.change(input, { target: { value: 'Worship' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'sermon' } });
    fireEvent.blur(input);
    expect(onChange.mock.calls.map(([next]) => next)).toEqual([['worship'], ['worship', 'sunday'], ['worship', 'sunday', 'sermon']]);
    expect(input.placeholder).toBe('');
  });

  it('removes a tag with its cross, and the last one with Backspace only when nothing is typed', () => {
    const { input, onChange } = setup(['one', 'two', 'three']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove one' }));
    expect(onChange).toHaveBeenLastCalledWith(['two', 'three']);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onChange).toHaveBeenLastCalledWith(['two']);
  });

  it('splits a pasted list and leaves a single word to the field', () => {
    const { input, onChange } = setup();
    expect(paste(input, 'easter').defaultPrevented).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    paste(input, 'easter morning, choir\nlive');
    expect(onChange).toHaveBeenLastCalledWith(['easter morning', 'choir', 'live']);
  });

  it('ends an email at a space or semicolon when asked to', () => {
    const { input, onChange } = setup([], { splitOnSpace: true });
    paste(input, 'one@example.org; two@example.org');
    expect(onChange).toHaveBeenLastCalledWith(['one@example.org', 'two@example.org']);
  });

  it('takes its error from the field, and does nothing while disabled', () => {
    const { input } = setup(['one'], { disabled: true }, true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Remove one' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
