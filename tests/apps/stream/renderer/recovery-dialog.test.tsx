import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { RecoveryDialog } from '../../../../apps/stream/renderer/dialogs/recovery-dialog';

afterEach(cleanup);

const files = [
  { name: '.lumastream-recovery-video-123e4567-e89b-12d3-a456-426614174000.webm', sizeBytes: 5 * 1024 * 1024, modifiedAt: 1_700_000_000_000 },
  { name: '.lumastream-recovery-track-2-123e4567-e89b-12d3-a456-426614174000.webm', sizeBytes: 1024 * 1024, modifiedAt: 1_700_000_000_000 },
];

describe('RecoveryDialog', () => {
  it('lists each unfinished recording with named Recover and Discard actions', () => {
    const onRecover = vi.fn();
    const onDiscard = vi.fn();
    render(<RecoveryDialog files={files} onRecover={onRecover} onDiscard={onDiscard} onClose={vi.fn()} />);
    const list = screen.getByRole('list', { name: 'Unfinished recordings' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: /^Recover Video/ })[0]!);
    expect(onRecover).toHaveBeenCalledWith(files[0]!.name);
    fireEvent.click(screen.getAllByRole('button', { name: /^Discard Audio 2/ })[0]!);
    expect(onDiscard).toHaveBeenCalledWith(files[1]!.name);
  });
  it('warns that discarding deletes the file and can be postponed', () => {
    const onClose = vi.fn();
    render(<RecoveryDialog files={files} onRecover={vi.fn()} onDiscard={vi.fn()} onClose={onClose} />);
    expect(screen.getByText(/permanently deletes/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Decide later' }));
    expect(onClose).toHaveBeenCalled();
  });
});
