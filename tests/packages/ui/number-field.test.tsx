// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NumberField } from '@lumacast/ui';

afterEach(cleanup);

it('discards an edit on Escape and commits a clamped value on Enter', () => {
  const changed = vi.fn();
  function Example() {
    const [value, setValue] = useState(20);
    return <NumberField aria-label="Opacity" value={value} min={0} max={100}
      onValueChange={(next) => { changed(next); setValue(next); }} />;
  }
  render(<Example />);
  const input = screen.getByRole('spinbutton', { name: 'Opacity' });
  input.focus();
  fireEvent.change(input, { target: { value: '75' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(changed).not.toHaveBeenCalled();
  expect((input as HTMLInputElement).value).toBe('20');
  input.focus();
  fireEvent.change(input, { target: { value: '150' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(changed).toHaveBeenCalledWith(100);
  expect((input as HTMLInputElement).value).toBe('100');
});
