import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '@lumacast/ui';
import { RecoveryBanner } from '../../../../../apps/chord/renderer/shell/recovery-banner';
import { createDocumentNavigation } from '../../../../../apps/chord/renderer/shell/document-navigation';
import { createChordStore } from '../../../../../apps/chord/renderer/store/create-store';
import { createMockApi } from '../../../../../apps/chord/renderer/mock-api';
import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import type { ChordDesktopAPI, RecoveryEntry } from '../../../../../apps/chord/shared/desktop-api';
import type { confirmChoice } from '../../../../../apps/chord/renderer/components/confirm-dialog';

const api = vi.hoisted(() => ({ current: null as unknown as ChordDesktopAPI }));
vi.mock('../../../../../apps/chord/renderer/api', () => ({ getApi: () => api.current }));

afterEach(cleanup);

const entry = (id: string, title: string, savedAt = '2026-11-12T14:32:00.000Z'): RecoveryEntry => ({ id, title, path: null, savedAt });

describe('RecoveryBanner', () => {
  function mount(entries: RecoveryEntry[], restoreRecovery = vi.fn(async () => true)) {
    api.current = {
      ...createMockApi(),
      listRecovery: vi.fn(async () => entries),
      clearRecovery: vi.fn(async () => {}),
    };
    render(<><RecoveryBanner navigation={{ restoreRecovery }} /><Toaster /></>);
    return { restoreRecovery, clear: vi.mocked(api.current.clearRecovery) };
  }

  it('shows nothing when no unsaved work was left behind', async () => {
    mount([]);
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  });

  it('offers the newest snapshot with its title and time, and mentions the others', async () => {
    mount([entry('a', 'Night Song'), entry('b', 'Older')]);
    expect(await screen.findByText(/Restore unsaved changes from /)).toBeInTheDocument();
    expect(screen.getByText(/Night Song \(and 1 more\)/)).toBeInTheDocument();
  });

  it('Restore hands the snapshot id to navigation and moves on to the next entry', async () => {
    const { restoreRecovery } = mount([entry('a', 'First'), entry('b', 'Second')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(restoreRecovery).toHaveBeenCalledWith('a');
    expect(await screen.findByText(/Second/)).toBeInTheDocument();
  });

  it('keeps the offer when a restore was declined (the user cancelled the save prompt)', async () => {
    const { restoreRecovery } = mount([entry('a', 'First')], vi.fn(async () => false));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(restoreRecovery).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
  });

  it('says so when the saved copies cannot be listed instead of staying silent', async () => {
    api.current = { ...createMockApi(), listRecovery: vi.fn(async () => { throw new Error('disk'); }) };
    render(<><RecoveryBanner navigation={{ restoreRecovery: vi.fn(async () => true) }} /><Toaster /></>);
    expect(await screen.findByText(/Couldn't check for unsaved changes/)).toBeInTheDocument();
  });

  it('says so when a discarded copy could not be deleted', async () => {
    const { clear } = mount([entry('a', 'First')]);
    clear.mockRejectedValueOnce(new Error('locked'));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(await screen.findByText(/Couldn't discard the saved copy/)).toBeInTheDocument();
  });

  it('Discard deletes that snapshot for good and removes the offer', async () => {
    const { clear } = mount([entry('a', 'First')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(clear).toHaveBeenCalledWith('a');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull());
  });
});

describe('document navigation and crash recovery', () => {
  function setup() {
    const recovered = { project: { ...createEmptyProject('2026-01-01T00:00:00.000Z', 'rec'), title: 'Recovered' }, path: null };
    const nav = {
      ...createMockApi(),
      readRecovery: vi.fn(async () => ({ ...recovered, mediaFailures: [{ channel: 'audio' as const, path: '/x.mp3', reason: 'not-found' as const }] })),
      requestWindowClose: vi.fn(async () => true),
    };
    const store = createChordStore(nav);
    const confirm = vi.fn<typeof confirmChoice>().mockResolvedValue('discard');
    const autosave = { discard: vi.fn(async () => {}), rearm: vi.fn() };
    const navigation = createDocumentNavigation({ api: nav, store, confirm, reportError: vi.fn(), autosave });
    return { api: nav, store, confirm, autosave, navigation, recovered };
  }

  it('restores a snapshot as a dirty document carrying the missing-media reason', async () => {
    const { store, navigation, api: nav } = setup();
    expect(await navigation.restoreRecovery('rec')).toBe(true);

    expect(nav.readRecovery).toHaveBeenCalledWith('rec');
    expect(store.getState().document.project.title).toBe('Recovered');
    expect(store.getState().dirty).toBe(true);
    expect(store.getState().mediaFailures.audio).toEqual({ path: '/x.mp3', reason: 'not-found' });
  });

  it('protects the document being edited before restoring over it', async () => {
    const { store, navigation, confirm } = setup();
    store.getState().setTitle('Work in progress');
    confirm.mockResolvedValue('cancel');

    expect(await navigation.restoreRecovery('rec')).toBe(false);
    expect(store.getState().document.project.title).toBe('Work in progress');
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the snapshot is gone', async () => {
    const { store, navigation, api: nav } = setup();
    nav.readRecovery.mockResolvedValue(null as never);
    const before = store.getState().document;
    expect(await navigation.restoreRecovery('gone')).toBe(false);
    expect(store.getState().document).toBe(before);
  });

  it('deletes the snapshot before a Don\'t Save close, so discarded work is not offered next launch', async () => {
    const { store, navigation, confirm, autosave, api: nav } = setup();
    store.getState().setTitle('Unsaved');
    confirm.mockResolvedValue('discard');

    expect(await navigation.closeDocument()).toBe(true);

    expect(autosave.discard).toHaveBeenCalledTimes(1);
    expect(autosave.discard.mock.invocationCallOrder[0]).toBeLessThan(nav.requestWindowClose.mock.invocationCallOrder[0]!);
  });

  it('keeps the snapshot when the user cancels the close', async () => {
    const { store, navigation, confirm, autosave } = setup();
    store.getState().setTitle('Unsaved');
    confirm.mockResolvedValue('cancel');
    expect(await navigation.closeDocument()).toBe(false);
    expect(autosave.discard).not.toHaveBeenCalled();
  });

  it('re-arms autosave when the main process vetoes the close after the snapshot was deleted', async () => {
    const { store, navigation, confirm, autosave, api: nav } = setup();
    store.getState().setTitle('Unsaved');
    confirm.mockResolvedValueOnce('discard').mockResolvedValue('cancel');
    nav.requestWindowClose.mockResolvedValueOnce(false);

    await navigation.closeDocument();

    expect(autosave.discard).toHaveBeenCalledTimes(1);
    expect(autosave.rearm).toHaveBeenCalled();
  });
});
