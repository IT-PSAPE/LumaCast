import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RenameField, type RenameFieldHandle } from '../../../../../../apps/cast/renderer/components/form/rename-field';

afterEach(cleanup);

function startRename(text = 'Deck 1') {
  fireEvent.doubleClick(screen.getByText(text));
  return screen.getByRole('textbox') as HTMLInputElement;
}

describe('RenameField', () => {
  it('rests as plain text with no interactive child, so a row containing it is not nested-interactive', () => {
    const { container } = render(<RenameField value="Deck 1" onValueChange={vi.fn()} />);
    expect(screen.getByText('Deck 1').tagName).toBe('SPAN');
    expect(container.querySelector('input,button,textarea,select,a')).toBeNull();
  });

  it('double-click enters an explicit rename mode with a named input and no type attribute', () => {
    render(<RenameField value="Deck 1" onValueChange={vi.fn()} label="Rename playlist" />);
    const input = startRename();
    expect(input.getAttribute('aria-label')).toBe('Rename playlist');
    expect(input.hasAttribute('type')).toBe(false);
    expect(input.value).toBe('Deck 1');
    expect(document.activeElement).toBe(input);
  });

  it('lets a plain click bubble to the parent row while resting', () => {
    const onRowClick = vi.fn();
    render(<div onClick={onRowClick}><RenameField value="Deck 1" onValueChange={vi.fn()} /></div>);
    fireEvent.click(screen.getByText('Deck 1'));
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it('commits a changed draft on Enter and returns to plain text', () => {
    const onValueChange = vi.fn();
    render(<RenameField value="Deck 1" onValueChange={onValueChange} />);
    const input = startRename();
    fireEvent.change(input, { target: { value: 'Deck 2' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onValueChange).toHaveBeenCalledWith('Deck 2');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('commits a changed draft on blur', () => {
    const onValueChange = vi.fn();
    render(<RenameField value="Deck 1" onValueChange={onValueChange} />);
    const input = startRename();
    fireEvent.change(input, { target: { value: 'Deck 2' } });
    fireEvent.blur(input);
    expect(onValueChange).toHaveBeenCalledWith('Deck 2');
  });

  it('discards the draft on Escape without committing, even if blur follows', () => {
    const onValueChange = vi.fn();
    render(<RenameField value="Deck 1" onValueChange={onValueChange} />);
    const input = startRename();
    fireEvent.change(input, { target: { value: 'Deck 2' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.blur(input);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByText('Deck 1')).toBeTruthy();
  });

  it('keeps Escape from also closing the panel it sits in', () => {
    const onPanelKeyDown = vi.fn();
    render(<div onKeyDown={onPanelKeyDown}><RenameField value="Deck 1" onValueChange={vi.fn()} /></div>);
    fireEvent.keyDown(startRename(), { key: 'Escape' });
    expect(onPanelKeyDown).not.toHaveBeenCalled();
  });

  it('never commits an unchanged or blank draft', () => {
    const onValueChange = vi.fn();
    render(<RenameField value="Deck 1" onValueChange={onValueChange} />);
    const input = startRename();
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByText('Deck 1')).toBeTruthy();
  });

  it('keeps Space and Enter from reaching a drag-activating row while renaming', () => {
    const onRowKeyDown = vi.fn();
    render(<div onKeyDown={onRowKeyDown}><RenameField value="Deck 1" onValueChange={vi.fn()} /></div>);
    const input = startRename();
    fireEvent.keyDown(input, { key: ' ' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRowKeyDown).not.toHaveBeenCalled();
  });

  it('exposes startEditing/stopEditing through the imperative handle', () => {
    const ref = createRef<RenameFieldHandle>();
    render(<RenameField ref={ref} value="Deck 1" onValueChange={vi.fn()} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    act(() => ref.current?.startEditing());
    expect(screen.getByRole('textbox')).toBeTruthy();
    act(() => ref.current?.stopEditing());
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('does not enter editing when disabled via enabled=false', () => {
    const ref = createRef<RenameFieldHandle>();
    render(<RenameField ref={ref} value="Deck 1" onValueChange={vi.fn()} enabled={false} />);
    fireEvent.doubleClick(screen.getByText('Deck 1'));
    act(() => ref.current?.startEditing());
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
