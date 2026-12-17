import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Field, NumberField, Slider, TextField, Textarea } from '@lumacast/ui';

const noop = () => undefined;

const controls = {
  TextField: () => <TextField value="" onValueChange={noop} />,
  NumberField: () => <NumberField value={1} onValueChange={noop} />,
  Textarea: () => <Textarea value="" onValueChange={noop} />,
};

describe.each(Object.entries(controls))('%s field wiring', (_name, renderControl) => {
  function composedField(error?: string) {
    return (
      <Field id="field-control" invalid={Boolean(error)} required>
        <Field.Label>Name</Field.Label>
        {renderControl()}
        {error ? <Field.Error>{error}</Field.Error> : <Field.Hint>Letters only</Field.Hint>}
      </Field>
    );
  }

  it('links its label, marks the control invalid, and describes the error', () => {
    render(composedField('Too long'));
    const control = screen.getByLabelText(/Name/);
    expect(control).toHaveAttribute('id', 'field-control');
    expect(control).toHaveAttribute('aria-labelledby', 'field-control-label');
    expect(control).toHaveAttribute('aria-invalid', 'true');
    expect(control).toHaveAccessibleDescription('Too long');
    expect(screen.getByRole('alert')).toHaveTextContent('Too long');
    expect(screen.queryByText('Letters only')).toBeNull();
  });

  it('wires the hint when there is no error and shows the required marker', () => {
    render(composedField());
    const control = screen.getByLabelText(/Name/);
    expect(control).not.toHaveAttribute('aria-invalid');
    expect(control).toHaveAccessibleDescription('Letters only');
    expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true');
  });

  it('inherits disabled state from Field', () => {
    render(
      <Field disabled>
        <Field.Label>Name</Field.Label>
        {renderControl()}
      </Field>,
    );
    expect(screen.getByLabelText('Name')).toBeDisabled();
  });
});

it('keeps a full-width control on the label line of an inline field', () => {
  render(
    <Field labelPlacement="inline">
      <Field.Label>Speed</Field.Label>
      <Slider value={1} min={0} max={2} onValueChange={noop} />
    </Field>,
  );
  const row = screen.getByText('Speed').closest('label')?.parentElement;
  expect(row).toHaveClass('flex-wrap', '[&>.w-full]:flex-1');
  expect(row?.lastElementChild).toHaveClass('w-full');
});
