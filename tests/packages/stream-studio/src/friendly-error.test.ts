import { describe, expect, it } from 'vitest';
import { friendlyError, ipcErrorMessage } from '../../../../packages/stream-studio/src/shared/friendly-error';

describe('ipcErrorMessage', () => {
  it('strips the Electron invoke prefix and error class name', () => {
    expect(ipcErrorMessage(new Error("Error invoking remote method 'stream:save': StreamKeyNotPersistedError: Not saved."))).toBe('Not saved.');
    expect(ipcErrorMessage(new Error("Error invoking remote method 'x': Error: Boom"))).toBe('Boom');
  });
  it('leaves ordinary messages untouched', () => {
    expect(ipcErrorMessage(new Error('Plain'))).toBe('Plain');
    expect(ipcErrorMessage('x')).toBe(friendlyError('x'));
  });
});
