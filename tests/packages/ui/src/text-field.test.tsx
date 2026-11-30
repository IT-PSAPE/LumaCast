import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Field, TextField, type TextFieldProps } from '@lumacast/ui';

function setup(props: Partial<TextFieldProps> & { error?: string; hint?: string; labelPlacement?: 'top' | 'inline' | 'hidden' } = {}) {
  const onValueChange = vi.fn();
  const { error, hint, labelPlacement, ...controlProps } = props;
  render(
    <Field labelPlacement={labelPlacement} invalid={Boolean(error)}>
      <Field.Label>Name</Field.Label>
      <TextField value="a" onValueChange={onValueChange} {...controlProps} />
      {error ? <Field.Error>{error}</Field.Error> : hint ? <Field.Hint>{hint}</Field.Hint> : null}
    </Field>,
  );
  return { input: screen.getByLabelText('Name') as HTMLInputElement, onValueChange };
}

describe('TextField escape hatches', () => {
  it('forwards ref to the input', () => {
    const ref = { current: null as HTMLInputElement | null };
    const { input } = setup({ ref });
    expect(ref.current).toBe(input);
  });

  it('supports a callback ref', () => {
    const ref = vi.fn();
    const { input } = setup({ ref });
    expect(ref).toHaveBeenCalledWith(input);
  });

  it('runs the consumer onKeyDown first; preventDefault skips Enter/Escape handling', () => {
    const order: string[] = [];
    const swallow = setup({
      commitOn: 'blur',
      onKeyDown: (event) => {
        order.push('consumer');
        event.preventDefault();
      },
    });
    swallow.input.focus();
    fireEvent.keyDown(swallow.input, { key: 'Enter' });
    expect(order).toEqual(['consumer']);
    expect(document.activeElement).toBe(swallow.input);
    cleanup();
    const pass = setup({ commitOn: 'blur', onKeyDown: () => order.push('consumer2') });
    pass.input.focus();
    fireEvent.keyDown(pass.input, { key: 'Enter' });
    expect(order).toEqual(['consumer', 'consumer2']);
    expect(document.activeElement).not.toBe(pass.input);
  });

  it('passes required, autoComplete, spellCheck and autoCapitalize', () => {
    const { input } = setup({ required: true, labelPlacement: 'hidden', autoComplete: 'off', spellCheck: false, autoCapitalize: 'none' });
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).toHaveAttribute('autocapitalize', 'none');
  });
});

describe('TextField onBlur and aria-label', () => {
  afterEach(cleanup);

  it('names an unlabelled field via aria-label', () => {
    render(<TextField value="" onValueChange={() => undefined} aria-label="Rename" />);
    expect(screen.getByRole('textbox', { name: 'Rename' })).toBeTruthy();
  });

  it('calls onBlur after a change-mode blur', () => {
    const onBlur = vi.fn();
    render(<TextField value="a" onValueChange={() => undefined} aria-label="n" onBlur={onBlur} />);
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it('commits the deferred draft before calling onBlur', () => {
    const calls: string[] = [];
    render(<TextField value="a" commitOn="blur" aria-label="n" onValueChange={(v) => calls.push(`commit:${v}`)} onBlur={() => calls.push('blur')} />);
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'b' } });
    fireEvent.blur(input);
    expect(calls).toEqual(['commit:b', 'blur']);
  });
});

describe('TextField inputProps', () => {
  it('spreads combobox attributes onto the input without overriding the field own props', () => {
    render(<TextField value="a" aria-label="n" onValueChange={() => undefined} inputProps={{ role: 'combobox', 'aria-expanded': true, 'aria-controls': 'list', 'data-shortcuts-scope': 'ignore' }} />);
    const input = screen.getByRole('combobox', { name: 'n' });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-controls')).toBe('list');
    expect(input.getAttribute('data-shortcuts-scope')).toBe('ignore');
  });
});
