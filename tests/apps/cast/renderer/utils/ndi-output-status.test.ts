import { describe, expect, it } from 'vitest';
import { ndiOutputRecord, type NdiOutputState } from '@lumacast/protocol';
import {
  deriveNdiOutputStatus,
  ndiFailure,
  ndiOutputStatusFromKey,
  ndiOutputStatusKey,
  ndiOutputStatusLabel,
} from '../../../../../apps/cast/renderer/utils/ndi-output-status';

const outputs = (over: Partial<NdiOutputState> = {}): NdiOutputState => ({ ...ndiOutputRecord(() => false), ...over });
type Diag = Parameters<typeof deriveNdiOutputStatus>[2];
const sender = (framesSent: number, connectionCount: number | null) => ({ connectionCount, performance: { framesSent } });
const diag = (over: Record<string, unknown>): Diag => ({
  runtimeLoaded: true,
  lastError: null,
  senders: { audience: null, stage: null },
  ...over,
}) as unknown as Diag;

describe('deriveNdiOutputStatus', () => {
  it('is off whenever the toggle is off', () => {
    expect(deriveNdiOutputStatus('audience', outputs(), diag({ runtimeLoaded: false, lastError: 'x' }))).toEqual({ kind: 'off' });
  });

  it('is ready when on with no receiver, and when diagnostics have not arrived', () => {
    expect(deriveNdiOutputStatus('audience', outputs({ audience: true }), diag({ senders: { audience: sender(0, 0), stage: null } }))).toEqual({ kind: 'ready' });
    expect(deriveNdiOutputStatus('audience', outputs({ audience: true }), null)).toEqual({ kind: 'ready' });
  });

  it('is live only with a connection and frames sent, and not when connectionCount is zero', () => {
    const on = outputs({ audience: true });
    expect(deriveNdiOutputStatus('audience', on, diag({ senders: { audience: sender(5, 2), stage: null } }))).toEqual({ kind: 'live' });
    expect(deriveNdiOutputStatus('audience', on, diag({ senders: { audience: sender(5, 0), stage: null } }))).toEqual({ kind: 'ready' });
    expect(deriveNdiOutputStatus('audience', on, diag({ senders: { audience: sender(0, null), stage: null } }))).toEqual({ kind: 'ready' });
  });

  it('is unavailable with the runtime-missing reason when the runtime did not load', () => {
    const status = deriveNdiOutputStatus('audience', outputs({ audience: true }), diag({ runtimeLoaded: false, lastError: 'Unable to load NDI runtime. Tried: /x' }));
    expect(status).toEqual({ kind: 'unavailable', reason: 'runtime-missing', message: 'Unable to load NDI runtime. Tried: /x' });
  });

  it('is unavailable with a generic error when the runtime loaded but no sender started', () => {
    const status = deriveNdiOutputStatus('audience', outputs({ audience: true }), diag({ lastError: 'Native shared-texture NDI output is unavailable' }));
    expect(status).toMatchObject({ kind: 'unavailable', reason: 'error' });
  });
});

describe('ndiFailure and labels', () => {
  it('reports only a runtime failure', () => {
    expect(ndiFailure(null)).toBeNull();
    expect(ndiFailure({ runtimeLoaded: false, lastError: null })).toBeNull();
    expect(ndiFailure({ runtimeLoaded: true, lastError: 'x' })).toBeNull();
    expect(ndiFailure({ runtimeLoaded: false, lastError: 'x' })?.reason).toBe('runtime-missing');
  });

  it('round-trips through the selector key, including messages containing the separator', () => {
    for (const status of [
      { kind: 'off' as const }, { kind: 'ready' as const }, { kind: 'live' as const },
      { kind: 'unavailable' as const, reason: 'runtime-missing' as const, message: 'a|b' },
      { kind: 'unavailable' as const, reason: 'error' as const, message: null },
    ]) {
      expect(ndiOutputStatusFromKey(ndiOutputStatusKey(status))).toEqual(status);
    }
  });

  it('labels every state', () => {
    expect(ndiOutputStatusLabel('Audience', { kind: 'off' })).toBe('Audience off');
    expect(ndiOutputStatusLabel('Audience', { kind: 'ready' })).toBe('Audience ready');
    expect(ndiOutputStatusLabel('Audience', { kind: 'live' })).toBe('Audience live');
    expect(ndiOutputStatusLabel('Audience', { kind: 'unavailable', reason: 'error', message: null })).toBe('Audience unavailable');
  });
});
