// @vitest-environment jsdom
import { createRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FieldIcon, FieldInput } from '@renderer/components/form/field';
import { FileTrigger } from '@renderer/components/form/file-trigger';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';

afterEach(cleanup);

it('preserves raw numeric drafts and clamps keyboard steps within a labeled field', () => {
  const changed = vi.fn();
  const blurred = vi.fn();
  function Form() {
    const [value, setValue] = useState('2');
    return <FieldInput label="Width" type="number" value={value} min={0} max={5} step={2}
      onChange={(next) => { changed(next); setValue(next); }} onBlur={blurred}
      suffix="px" wide><FieldIcon>W</FieldIcon></FieldInput>;
  }
  render(<Form />);
  const input = screen.getByRole('spinbutton', { name: 'Width' }) as HTMLInputElement;
  expect(input.getAttribute('aria-valuemax')).toBe('5');
  expect(screen.getByText('W')).toBeTruthy();
  expect(screen.getByText('px')).toBeTruthy();
  fireEvent.change(input, { target: { value: '-' } });
  expect(changed).toHaveBeenLastCalledWith('-');
  expect(input.value).toBe('-');
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(input.value).toBe('2');
  fireEvent.keyDown(input, { key: 'ArrowUp', shiftKey: true });
  expect(input.value).toBe('5');
  fireEvent.keyDown(input, { key: 'Home' });
  expect(input.value).toBe('0');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input.value).toBe('0');
  fireEvent.keyDown(input, { key: 'End' });
  expect(input.value).toBe('5');
  fireEvent.blur(input);
  expect(blurred).toHaveBeenCalledOnce();
});

it('forwards text field changes, input keys, adornments and disabled state', () => {
  const changed = vi.fn();
  const keys = vi.fn();
  const ref = createRef<HTMLInputElement>();
  const view = render(<FieldInput label="Secret" type="password" value="abc" onChange={changed}
    onKeyDown={keys} inputRef={ref} prefix="Prefix" suffix="Suffix" placeholder="Enter value">
    <FieldIcon>Ignored icon</FieldIcon>
  </FieldInput>);
  const input = screen.getByLabelText('Secret') as HTMLInputElement;
  expect(ref.current).toBe(input);
  expect(input.type).toBe('password');
  expect(screen.queryByText('Ignored icon')).toBeNull();
  fireEvent.change(input, { target: { value: 'def' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(changed).toHaveBeenCalledWith('def');
  expect(keys).toHaveBeenCalledOnce();
  view.rerender(<FieldInput value="locked" onChange={changed} disabled ariaLabel="Name" />);
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).disabled).toBe(true);
});

it('selects files, clears the input for reselection and releases forwarded refs', () => {
  const selected = vi.fn();
  const ref = createRef<HTMLInputElement>();
  const view = render(<FileTrigger.Root accept="image/*" multiple inputRef={ref} onSelect={selected}>
    <span>Import</span>
  </FileTrigger.Root>);
  const input = ref.current!;
  const file = new File(['image'], 'photo.png', { type: 'image/png' });
  expect(input.accept).toBe('image/*');
  expect(input.multiple).toBe(true);
  fireEvent.change(input, { target: { files: [] } });
  expect(selected).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { files: [file] } });
  expect(selected).toHaveBeenCalledOnce();
  expect(selected.mock.calls[0][0][0]).toBe(file);
  expect(input.value).toBe('');
  fireEvent.change(input, { target: { files: [file] } });
  expect(selected).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(ref.current).toBeNull();
});

it('supports hidden disabled file inputs and callback refs', () => {
  const ref = vi.fn();
  const view = render(<FileTrigger.Root hidden disabled inputRef={ref} onSelect={vi.fn()} />);
  const input = ref.mock.calls[0][0] as HTMLInputElement;
  expect(input.type).toBe('file');
  expect(input.disabled).toBe(true);
  expect(input.className).toContain('hidden');
  view.unmount();
  expect(ref).toHaveBeenLastCalledWith(null);
});

it('commits trimmed renames on Enter and blur while cancelling empty and unchanged names', () => {
  const changed = vi.fn();
  const ref = createRef<RenameFieldHandle>();
  render(<RenameField ref={ref} value="Original" onValueChange={changed} label="Playlist name" />);
  const display = screen.getByText('Original');
  fireEvent.doubleClick(display);
  let input = screen.getByRole('textbox', { name: 'Playlist name' }) as HTMLInputElement;
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 8]);
  fireEvent.change(input, { target: { value: '  New name  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(changed).toHaveBeenCalledExactlyOnceWith('New name');
  act(() => ref.current!.startEditing());
  input = screen.getByRole('textbox', { name: 'Playlist name' }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: '   ' } });
  fireEvent.blur(input);
  expect(changed).toHaveBeenCalledTimes(1);
  act(() => ref.current!.startEditing());
  input = screen.getByRole('textbox', { name: 'Playlist name' }) as HTMLInputElement;
  fireEvent.blur(input);
  expect(changed).toHaveBeenCalledTimes(1);
  act(() => ref.current!.startEditing());
  input = screen.getByRole('textbox', { name: 'Playlist name' }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Blur name' } });
  fireEvent.blur(input);
  expect(changed).toHaveBeenLastCalledWith('Blur name');
});

it('keeps editing keys and pointer events within the field, and cancels without saving', () => {
  const changed = vi.fn();
  const parentKey = vi.fn();
  const parentClick = vi.fn();
  const parentPointer = vi.fn();
  const ref = createRef<RenameFieldHandle>();
  const view = render(<div onKeyDown={parentKey} onClick={parentClick} onPointerDown={parentPointer}>
    <RenameField ref={ref} value="Original" onValueChange={changed} />
  </div>);
  act(() => ref.current!.startEditing());
  const input = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Discard me' } });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', repeat: true });
  fireEvent.keyDown(input, { key: 'Escape', shiftKey: true });
  expect(document.activeElement).toBe(input);
  fireEvent.click(input);
  fireEvent.pointerDown(input);
  fireEvent.keyDown(input, { key: ' ' });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(parentClick).not.toHaveBeenCalled();
  expect(parentPointer).not.toHaveBeenCalled();
  expect(parentKey).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByText('Original')).toBeTruthy();
  act(() => ref.current!.startEditing());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped' } });
  act(() => ref.current!.stopEditing());
  expect(changed).not.toHaveBeenCalled();
  view.rerender(<RenameField ref={ref} value="External" onValueChange={changed} enabled={false} />);
  fireEvent.doubleClick(screen.getByText('External'));
  act(() => ref.current!.startEditing());
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('leaves focus with the control that receives it during a row rename', async () => {
  const changed = vi.fn();
  render(<>
    <div role="button" tabIndex={0}><RenameField value="Original" onValueChange={changed} /></div>
    <button type="button">Outside</button>
  </>);
  const outside = screen.getByRole('button', { name: 'Outside' });
  fireEvent.doubleClick(screen.getByText('Original'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Saved' } });
  await act(async () => outside.focus());
  expect(changed).toHaveBeenCalledExactlyOnceWith('Saved');
  expect(document.activeElement).toBe(outside);
  fireEvent.doubleClick(screen.getByText('Original'));
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  outside.focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(outside);
  expect(changed).toHaveBeenCalledOnce();
});
