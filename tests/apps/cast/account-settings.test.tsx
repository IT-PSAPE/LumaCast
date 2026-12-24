// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsPanel } from '@renderer/screens/settings/account-settings-panel';

const api = vi.hoisted(() => ({
  sessionDiscover: vi.fn(async () => ({ name: 'Studio Mac', id: 'AN7K 42QF' })),
  sessionSetName: vi.fn(async (_input: object) => {}),
  writeClipboardText: vi.fn(async (_text: string) => {}),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: api,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

beforeEach(() => { vi.clearAllMocks(); window.localStorage.clear(); });
afterEach(cleanup);

async function open() {
  render(<AccountSettingsPanel />);
  return screen.findByRole<HTMLInputElement>('textbox', { name: 'Name' });
}
async function rename(field: HTMLInputElement, value: string) {
  await act(async () => {
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  });
}

describe('Account settings', () => {
  it('starts with the computer’s name, and saves another one once it is finished', async () => {
    const field = await open();
    expect(field.value).toBe('Studio Mac');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'An' } });
    expect(api.sessionSetName).not.toHaveBeenCalled();
    await rename(field, ' Anavee ');
    expect(api.sessionSetName).toHaveBeenCalledExactlyOnceWith({ name: 'Anavee' });
  });

  it('needs a name, and says why one could not be saved', async () => {
    const field = await open();
    await rename(field, '  ');
    expect(screen.getByRole('alert').textContent).toBe('Enter your name.');
    expect(api.sessionSetName).not.toHaveBeenCalled();
    api.sessionSetName.mockRejectedValueOnce(new Error('The settings could not be written.'));
    await rename(field, 'Anavee');
    expect(screen.getByRole('alert').textContent).toBe('The settings could not be written.');
    await rename(field, 'Anavee B');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('copies the ID others can invite this operator by', async () => {
    await open();
    expect(screen.getByText('AN7K 42QF')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })); });
    expect(api.writeClipboardText).toHaveBeenCalledWith('AN7K 42QF');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  });
});
