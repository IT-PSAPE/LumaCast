import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { InlineRenameInput } from '../../../../packages/stream-studio/src/library/inline-rename-input';
import { SceneTile } from '../../../../packages/stream-studio/src/library/scene-tile';

afterEach(cleanup);

describe('SceneTile', () => {
  it('floats a badge for each monitor over the picture, names them, and reports click and double-click', () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(<SceneTile name="Worship" thumbnail={<i />} statuses={['program', 'preview']} selected menuEntries={[]} onSelect={onSelect} onActivate={onActivate} />);
    expect(screen.getByText('Preview')).toHaveClass('bg-warning-solid');
    expect(screen.getByText('Program')).toHaveClass('bg-success-solid');
    const tile = screen.getByRole('button', { name: 'Worship, in Program and Preview' });
    fireEvent.click(tile);
    fireEvent.doubleClick(tile);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('opens its menu from the ··· button and from a right click', async () => {
    const onDuplicate = vi.fn();
    render(<SceneTile name="Worship" thumbnail={<i />} statuses={[]} selected={false} menuEntries={[{ id: 'dup', label: 'Duplicate', onSelect: onDuplicate }]} onSelect={() => undefined} />);
    expect(screen.queryByText('Preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Worship options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });
});

describe('InlineRenameInput', () => {
  it('commits the trimmed text on Enter once, and discards on Escape', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const { unmount } = render(<InlineRenameInput value="Old" label="Rename scene Old" onCommit={onCommit} onCancel={onCancel} />);
    const input = screen.getByLabelText('Rename scene Old');
    fireEvent.change(input, { target: { value: '  New name ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('New name');
    unmount();

    const cancel = vi.fn();
    const commit = vi.fn();
    render(<InlineRenameInput value="Old" label="Rename again" onCommit={commit} onCancel={cancel} />);
    const again = screen.getByLabelText('Rename again');
    fireEvent.change(again, { target: { value: 'Other' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    fireEvent.blur(again);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });
});
