import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Field, OverlayStackProvider, Select as BareSelect, type SelectProps } from '@lumacast/ui';
import type { ReactNode } from 'react';

afterEach(cleanup);

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
] as const;

const RICH = [
  { value: 'a', label: <span data-testid="rich-a"><b>Logo</b> Alpha</span>, textValue: 'Alpha model' },
  { value: 'b', label: <span>Beta <i>Free</i></span>, textValue: 'Beta model' },
];

function Select<T>({ label, options = [], children, ...props }: Omit<SelectProps<T>, 'children'> & { label: string; options?: ReadonlyArray<{ value: T; label: ReactNode; textValue?: string; disabled?: boolean }>; children?: ReactNode }) {
  return (
    <Field>
      <Field.Label>{label}</Field.Label>
      <BareSelect {...props}>
        {options.map((option) => <BareSelect.Option key={String(option.value)} value={option.value} textValue={option.textValue} disabled={option.disabled}>{option.label}</BareSelect.Option>)}
        {children}
      </BareSelect>
    </Field>
  );
}

// Base UI's Select settles its floating position/open state asynchronously;
// a subsequent interaction needs a tick for that to land (mirrors the
// FieldSelect tests this component's styling was extracted from).
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('Select', () => {
  it('restores pointer interaction when portalled into the non-interactive overlay root', async () => {
    const onValueChange = vi.fn();
    render(<OverlayStackProvider><Select value="a" onValueChange={onValueChange} options={OPTIONS} label="Letter" /></OverlayStackProvider>);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    const option = screen.getByRole('option', { name: 'Beta' });
    expect(document.getElementById('overlay-root')).toContainElement(option);
    expect(option.closest('.pointer-events-auto')).not.toBeNull();
    fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(option, { pointerType: 'mouse', button: 0 });
    fireEvent.click(option);
    await settle();
    expect(onValueChange).toHaveBeenCalledWith('b');
  });

  it('renders the selected option label in the trigger', () => {
    render(<Select value="b" onValueChange={vi.fn()} options={OPTIONS} label="Letter" />);
    expect(screen.getByRole('combobox', { name: 'Letter' })).toHaveTextContent('Beta');
  });

  it('shows a shorter label in the trigger when the option gives one', () => {
    render(<Select value="a" onValueChange={vi.fn()} label="Letter"><BareSelect.Option value="a" selectedLabel="Alpha">Alpha · first</BareSelect.Option></Select>);
    expect(screen.getByRole('combobox', { name: 'Letter' }).textContent).toBe('Alpha');
  });

  it('opens the popup and lists every option', async () => {
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();

    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('shows the pressed surface while the popup is open and keeps focus styling', async () => {
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.click(trigger);
    await settle();

    expect(trigger).toHaveAttribute('data-popup-open');
    expect(trigger.className).toContain('data-popup-open:bg-surface-pressed');
    expect(trigger.className).toContain('focus:ring-focus-ring');
  });

  it('calls onValueChange with the chosen option', async () => {
    const onValueChange = vi.fn();
    render(<Select value="a" onValueChange={onValueChange} options={OPTIONS} label="Letter" />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();

    fireEvent.keyDown(document.activeElement ?? trigger, { key: 'ArrowDown' });
    await settle();
    fireEvent.keyDown(document.activeElement ?? trigger, { key: 'Enter' });
    await settle();

    expect(onValueChange).toHaveBeenCalledWith('b');
  });

  it('disables the trigger via Base UI, exposing data-disabled', () => {
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" disabled />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    expect(trigger.hasAttribute('data-disabled')).toBe(true);
  });
});

describe('Select rich labels and onBlur', () => {
  it('renders the rich label in the trigger and names options by textValue', async () => {
    render(<Select value="a" onValueChange={vi.fn()} options={RICH} label="Model" />);
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    expect(trigger).toContainElement(screen.getByTestId('rich-a'));
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    expect(screen.getByRole('option', { name: 'Beta model' })).toBeTruthy();
  });

  it('uses textValue for typeahead', async () => {
    const onValueChange = vi.fn();
    render(<Select value="a" onValueChange={onValueChange} options={RICH} label="Model" />);
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    fireEvent.keyDown(document.activeElement ?? trigger, { key: 'b' });
    await settle();
    fireEvent.keyDown(document.activeElement ?? trigger, { key: 'Enter' });
    await settle();
    expect(onValueChange).toHaveBeenCalledWith('b');
  });

  it('still works with plain-string options', () => {
    render(<Select value="c" onValueChange={vi.fn()} options={OPTIONS} label="Letter" />);
    expect(screen.getByRole('combobox', { name: 'Letter' })).toHaveTextContent('Gamma');
  });

  it('does not fire onBlur when the popup opens', async () => {
    const onBlur = vi.fn();
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" onBlur={onBlur} />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    expect(screen.getAllByRole('option').length).toBe(3);
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('fires onBlur when focus leaves the closed select', () => {
    const onBlur = vi.fn();
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" onBlur={onBlur} />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    trigger.blur();
    expect(onBlur).toHaveBeenCalledTimes(1);
  });
});

describe('Select composition', () => {
  it('renders Select.Group headings as non-selectable labels and keeps option order', async () => {
    const onValueChange = vi.fn();
    render(
      <Select value="b" onValueChange={onValueChange} label="Letter">
        <BareSelect.Group label="First">
          <BareSelect.Option value="a">Alpha</BareSelect.Option>
          <BareSelect.Option value="b">Beta</BareSelect.Option>
        </BareSelect.Group>
        <BareSelect.Group label="Second">
          <BareSelect.Option value="c">Gamma</BareSelect.Option>
        </BareSelect.Group>
      </Select>,
    );
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    expect(trigger).toHaveTextContent('Beta');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    expect(screen.getByText('First')).toBeTruthy();
    expect(screen.getByText('Second')).toBeTruthy();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(screen.getByRole('option', { name: 'Gamma' }).closest('[role="group"]')).toHaveAccessibleName('Second');
  });

  it('marks a disabled option as disabled', async () => {
    render(<Select value="a" onValueChange={vi.fn()} label="Letter" options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta', disabled: true }]} />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    expect(screen.getByRole('option', { name: 'Beta' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('composes Select.Content in the trigger before the value, not in the popup', async () => {
    render(
      <Select value="a" onValueChange={vi.fn()} label="Letter">
        <BareSelect.Content><span data-testid="lead">Lead</span></BareSelect.Content>
        <BareSelect.Option value="a">Alpha</BareSelect.Option>
      </Select>,
    );
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    expect(trigger).toContainElement(screen.getByTestId('lead'));
    expect(trigger).toHaveTextContent('Alpha');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getAllByTestId('lead')).toHaveLength(1);
  });

  it('reports a wrapper component around Select.Option instead of dropping it silently', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function WrappedOption() {
      return <BareSelect.Option value="b">Beta</BareSelect.Option>;
    }
    render(
      <Select value="a" onValueChange={vi.fn()} label="Letter">
        <BareSelect.Option value="a">Alpha</BareSelect.Option>
        <WrappedOption />
      </Select>,
    );
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![0]).toContain('WrappedOption');
    error.mockRestore();
  });

  it('draws its trigger and option glyphs from icon size tokens', async () => {
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    expect(trigger.querySelector('svg')).toHaveClass('size-icon-sm');
    expect(trigger.querySelector('svg')).not.toHaveAttribute('width', '14');
  });

  it('supports non-string option values', async () => {
    const onValueChange = vi.fn();
    render(
      <Select<number> value={2} onValueChange={onValueChange} label="Number">
        <BareSelect.Option value={1}>One</BareSelect.Option>
        <BareSelect.Option value={2}>Two</BareSelect.Option>
      </Select>,
    );
    expect(screen.getByRole('combobox', { name: 'Number' })).toHaveTextContent('Two');
  });

  it('uses the popover shadow token on the popup', async () => {
    render(<Select value="a" onValueChange={vi.fn()} options={OPTIONS} label="Letter" />);
    const trigger = screen.getByRole('combobox', { name: 'Letter' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await settle();
    const popup = screen.getAllByRole('option')[0]!.closest('[class*="shadow-"]') as HTMLElement;
    expect(popup.className).toContain('shadow-popover');
    expect(popup.className).not.toContain('shadow-lg');
  });
});
