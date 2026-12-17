import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimeCondition } from '@lumacast/automation';
import { PathFields, withKind } from '../../../../../../apps/cast/renderer/screens/automation-editor/path-fields';
import { chooseOption } from './choose-option';

afterEach(cleanup);

const renderFields = (when: TimeCondition) => {
  const onChange = vi.fn();
  const view = render(<PathFields when={when} onChange={onChange} />);
  return { onChange, ...view };
};
const time = (name = 'Time') => screen.getByLabelText(name) as HTMLInputElement;

describe('PathFields', () => {
  it('shows one time for before, after and at', () => {
    renderFields({ kind: 'after', time: '17:30' });
    expect(screen.getByRole('combobox', { name: 'When' })).toHaveTextContent('After');
    expect(time()).toHaveValue('17:30');
    expect(screen.queryByLabelText('From')).toBeNull();
  });

  it('shows From and To for between', () => {
    renderFields({ kind: 'between', from: '08:00', to: '12:30' });
    expect(screen.getByRole('combobox', { name: 'When' })).toHaveTextContent('Between');
    expect(time('From')).toHaveValue('08:00');
    expect(time('To')).toHaveValue('12:30');
    expect(screen.queryByLabelText('Time')).toBeNull();
  });

  it('shows no seconds', () => {
    renderFields({ kind: 'at', time: '09:05' });
    expect(time().step).not.toBe('1');
  });

  it('keeps the time when the kind changes', async () => {
    const { onChange } = renderFields({ kind: 'before', time: '11:00' });
    await chooseOption('When', 'At');
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'at', time: '11:00' });
  });

  it('starts between at the time it had and ends it an hour later', async () => {
    const { onChange } = renderFields({ kind: 'before', time: '11:00' });
    await chooseOption('When', 'Between');
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'between', from: '11:00', to: '12:00' });
  });

  it('keeps the start of between when it becomes another kind', async () => {
    const { onChange } = renderFields({ kind: 'between', from: '08:00', to: '12:30' });
    await chooseOption('When', 'After');
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'after', time: '08:00' });
  });

  it('wraps the end of between past midnight', () => {
    expect(withKind({ kind: 'at', time: '23:30' }, 'between')).toEqual({ kind: 'between', from: '23:30', to: '00:30' });
    expect(withKind({ kind: 'at', time: '10:15' }, 'at')).toEqual({ kind: 'at', time: '10:15' });
  });

  it('passes on a whole time', () => {
    const { onChange } = renderFields({ kind: 'before', time: '11:00' });
    fireEvent.change(time(), { target: { value: '13:45' } });
    expect(onChange).toHaveBeenCalledWith({ kind: 'before', time: '13:45' });
  });

  it('changes only the end of between when To is edited', () => {
    const { onChange } = renderFields({ kind: 'between', from: '08:00', to: '12:30' });
    fireEvent.change(time('To'), { target: { value: '14:00' } });
    expect(onChange).toHaveBeenCalledWith({ kind: 'between', from: '08:00', to: '14:00' });
  });

  it('ignores an empty or half-typed time and leaves the field as typed until it loses focus', () => {
    const { onChange } = renderFields({ kind: 'before', time: '11:00' });
    const input = time();

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.change(input, { target: { value: '10:30:15' } });

    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '' } });
    expect(input).toHaveValue('');

    fireEvent.blur(input);
    expect(input).toHaveValue('11:00');
  });

  it('follows a change from outside', () => {
    const { rerender, onChange } = renderFields({ kind: 'before', time: '11:00' });
    rerender(<PathFields when={{ kind: 'before', time: '18:00' }} onChange={onChange} />);
    expect(time()).toHaveValue('18:00');
  });
});
