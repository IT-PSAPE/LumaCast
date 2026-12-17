import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WaitFields } from '../../../../../../apps/cast/renderer/screens/automation-editor/wait-fields';
import { chooseOption } from './choose-option';

afterEach(cleanup);

// The editor keeps the length and hands it back, so the field is tried with a parent that does the same.
function Harness({ initial, onChange = vi.fn() }: { initial: number; onChange?: (ms: number) => void }) {
  const [ms, setMs] = useState(initial);
  return <WaitFields durationMs={ms} onChange={(next) => { setMs(next); onChange(next); }} />;
}

const amount = () => screen.getByRole('spinbutton', { name: 'Duration' });
const unit = () => screen.getByRole('combobox', { name: 'Unit' });

describe('WaitFields', () => {
  it.each([
    [8000, '8', 'seconds'],
    [500, '0.5', 'seconds'],
    [60_000, '1', 'minutes'],
    [90_000, '1.5', 'minutes'],
    [75_000, '75', 'seconds'],
  ])('reads %i ms as %s %s', (ms, shown, word) => {
    render(<Harness initial={ms} />);
    expect(amount()).toHaveValue(shown);
    expect(unit()).toHaveTextContent(word);
  });

  it('reports the length while it is typed, so the label follows', () => {
    const onChange = vi.fn();
    render(<Harness initial={1000} onChange={onChange} />);

    fireEvent.change(amount(), { target: { value: '2.5' } });

    expect(onChange).toHaveBeenLastCalledWith(2500);
  });

  it('keeps at most three decimals and never goes below zero', () => {
    const onChange = vi.fn();
    render(<Harness initial={1000} onChange={onChange} />);

    fireEvent.change(amount(), { target: { value: '1.23456' } });
    expect(onChange).toHaveBeenLastCalledWith(1235);

    fireEvent.change(amount(), { target: { value: '-4' } });
    expect(onChange).toHaveBeenLastCalledWith(0);
  });

  it('keeps the number when the unit changes', async () => {
    const onChange = vi.fn();
    render(<Harness initial={500} onChange={onChange} />);

    await chooseOption('Unit', 'minutes');

    expect(onChange).toHaveBeenLastCalledWith(30_000);
    expect(amount()).toHaveValue('0.5');
    expect(unit()).toHaveTextContent('minutes');
  });

  it('keeps the unit it produced when the length would read better in another', () => {
    render(<Harness initial={60_000} />);
    expect(unit()).toHaveTextContent('minutes');

    fireEvent.change(amount(), { target: { value: '0.5' } });

    expect(unit()).toHaveTextContent('minutes');
    expect(amount()).toHaveValue('0.5');
  });

  it('works out the unit again when the length changes from outside', () => {
    const { rerender } = render(<WaitFields durationMs={8000} onChange={vi.fn()} />);
    expect(unit()).toHaveTextContent('seconds');

    rerender(<WaitFields durationMs={120_000} onChange={vi.fn()} />);

    expect(unit()).toHaveTextContent('minutes');
    expect(amount()).toHaveValue('2');
  });
});
