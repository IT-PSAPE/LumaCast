// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RichRange } from '@lumacast/composition';
import { useInlineFontSize } from '../../../apps/cast/renderer/features/canvas/inline-text-font-size';

const range: RichRange = { start: { block: 0, offset: 0 }, end: { block: 0, offset: 3 } };

function setup() {
  const apply = vi.fn();
  const cancel = vi.fn();
  function Field({ selected = range, display = '20' }: { selected?: RichRange; display?: string }) {
    const { field } = useInlineFontSize({ range: selected, display, applyToggle: apply, onEscape: cancel });
    return <input aria-label="Size" value={field.value}
      onChange={(event) => field.onChange(event.target.value)}
      onKeyDown={field.onKeyDown} onBlur={field.onBlur} />;
  }
  const result = render(<Field />);
  const input = screen.getByRole('textbox', { name: 'Size' });
  return { input, apply, cancel, rerender: (selected: RichRange, display?: string) => result.rerender(<Field selected={selected} display={display} />) };
}

afterEach(cleanup);

describe('inline font size drafts', () => {
  it('commits a rounded draft once on Enter, with a minimum size of one', () => {
    const { input, apply } = setup();
    input.focus();
    fireEvent.blur(input);
    expect(apply).not.toHaveBeenCalled();
    input.focus();
    fireEvent.change(input, { target: { value: ' 0.4 ' } });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(apply).toHaveBeenCalledExactlyOnceWith({ fontSize: 1 });
    expect((input as HTMLInputElement).value).toBe('20');
  });

  it.each(['', ' ', 'NaN', 'Infinity'])('discards invalid draft %j', (draft) => {
    const { input, apply } = setup();
    input.focus();
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.blur(input);
    expect(apply).not.toHaveBeenCalled();
  });

  it('abandons a draft when the target selection changes', () => {
    const { input, apply, rerender } = setup();
    input.focus();
    fireEvent.change(input, { target: { value: '35' } });
    rerender({ start: { block: 1, offset: 0 }, end: { block: 1, offset: 2 } }, '12');
    fireEvent.blur(input);
    expect(apply).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('12');
  });

  it('steps immediately, avoids a duplicate blur commit, and cancels on Escape', () => {
    const { input, apply, cancel } = setup();
    input.focus();
    fireEvent.change(input, { target: { value: '1.6' } });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(apply.mock.calls).toEqual([[{ fontSize: 3 }], [{ fontSize: 2 }]]);
    fireEvent.blur(input);
    expect(apply).toHaveBeenCalledTimes(2);
    input.focus();
    fireEvent.change(input, { target: { value: '42' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.blur(input);
    expect(cancel).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('ignores stepping a nonnumeric draft', () => {
    const { input, apply } = setup();
    fireEvent.change(input, { target: { value: 'bad' } });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(apply).not.toHaveBeenCalled();
  });
});
