// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NDI_OUTPUT_NAMES, type NdiActiveSenderDiagnostics, type NdiDiagnostics, type NdiOutputState } from '@lumacast/protocol';
import { deriveNdiOutputStatus, isSenderLive, ndiFailure, ndiOutputStatusFromKey, ndiOutputStatusKey, ndiOutputStatusLabel, ndiOutputTone } from '../../../apps/cast/renderer/utils/ndi-output-status';
import { buildNdiTakeScopeKey, claimNdiTakeCorrelation, consumeNdiTakeCorrelation, doesTakeCorrelationMatch, hasPendingNdiTakeCorrelation, noteNdiTakeCorrelation, resetNdiTakeCorrelationsForTest } from '../../../apps/cast/renderer/utils/ndi-take-correlation';
import { AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT, dispatchAutomationLiveSlideEvent, dispatchAutomationTriggerEvent } from '../../../apps/cast/renderer/utils/automation-events';

const state: NdiOutputState = { audience: true, stage: false, 'aux-1': false, 'aux-2': false };
function sender(connections: number | null, framesSent: number): NdiActiveSenderDiagnostics {
  return { connectionCount: connections, performance: { framesSent } } as NdiActiveSenderDiagnostics;
}
function diagnostics(extra: Partial<NdiDiagnostics> = {}): NdiDiagnostics {
  return {
    runtimeLoaded: true, lastError: null,
    senders: { audience: null, stage: null, 'aux-1': null, 'aux-2': null },
    ...extra,
  } as NdiDiagnostics;
}
afterEach(() => { resetNdiTakeCorrelationsForTest(); vi.unstubAllGlobals(); });

describe('NDI output status', () => {
  it('distinguishes disabled, ready, live and unavailable outputs', () => {
    expect(deriveNdiOutputStatus('stage', state, diagnostics({ hostRestarting: true }))).toEqual({ kind: 'off' });
    expect(deriveNdiOutputStatus('audience', state, null)).toEqual({ kind: 'ready' });
    const senders = { audience: sender(1, 42), stage: null, 'aux-1': null, 'aux-2': null };
    expect(deriveNdiOutputStatus('audience', state, diagnostics({ senders }))).toEqual({ kind: 'live' });
    expect(isSenderLive(sender(null, 42))).toBe(false);
    expect(isSenderLive(sender(0, 42))).toBe(false);
    expect(isSenderLive(sender(1, 0))).toBe(false);
    expect(isSenderLive(null)).toBe(false);
    expect(deriveNdiOutputStatus('audience', state, diagnostics({ hostRestarting: true }))).toMatchObject({ kind: 'unavailable', reason: 'host-restarting' });
    expect(deriveNdiOutputStatus('audience', state, diagnostics({ runtimeLoaded: false, lastError: 'missing runtime' }))).toEqual({
      kind: 'unavailable', reason: 'runtime-missing', message: 'missing runtime',
    });
    expect(ndiFailure(diagnostics({ hostRestartRequired: true, lastError: 'restart' }))).toMatchObject({ reason: 'host-restart-required' });
    expect(deriveNdiOutputStatus('audience', state, diagnostics({ lastError: 'sender failed' }))).toEqual({
      kind: 'unavailable', reason: 'error', message: 'sender failed',
    });
    expect(ndiFailure(diagnostics({ hostRestarting: true, lastError: 'retry' }))).toBeNull();
    expect(ndiFailure(null)).toBeNull();
  });

  it('preserves failure details in selector keys and displays the corresponding label', () => {
    const failure = { kind: 'unavailable', reason: 'runtime-missing', message: 'first|second' } as const;
    expect(ndiOutputStatusFromKey(ndiOutputStatusKey(failure))).toEqual(failure);
    expect(ndiOutputStatusFromKey('unavailable|unknown|')).toEqual({ kind: 'unavailable', reason: 'error', message: null });
    for (const kind of ['off', 'ready', 'live'] as const) {
      expect(ndiOutputStatusFromKey(ndiOutputStatusKey({ kind }))).toEqual({ kind });
      expect(ndiOutputStatusLabel('Audience', { kind })).toBe(`Audience ${kind}`);
    }
    expect(ndiOutputStatusLabel('Audience', failure)).toBe('Audience unavailable');
    expect(ndiOutputStatusLabel('Audience', { kind: 'unavailable', reason: 'host-restarting', message: null })).toBe('Audience restarting');
    expect(ndiOutputTone.unavailable).toBe('warning');
  });
});

describe('NDI take correlations', () => {
  it('keeps a take available until every output has consumed it', () => {
    expect(buildNdiTakeScopeKey('entry', { type: 'lyric', id: 'song' })).toBe('entry:entry');
    expect(buildNdiTakeScopeKey(null, { type: 'lyric', id: 'song' })).toBe('item:lyric:song');
    expect(buildNdiTakeScopeKey(null, null)).toBeNull();
    expect(noteNdiTakeCorrelation({ kind: 'take', slideId: 's', outputScopeKey: null, issuedAtMs: 1000 })).toBeNull();
    const sequence = noteNdiTakeCorrelation({ kind: 'take', slideId: 's', outputScopeKey: 'scope', reason: 'jump', issuedAtMs: 1000 })!;
    for (const name of NDI_OUTPUT_NAMES) {
      expect(hasPendingNdiTakeCorrelation(name, 's', 'scope', 1001)).toBe(true);
      const claim = claimNdiTakeCorrelation(name, 's', 'scope', 1001);
      expect(claim).toMatchObject({ sequenceId: sequence, slideId: 's', outputScopeKey: 'scope', kind: 'take', reason: 'jump', takeIssuedAtMs: 1000 });
      expect(doesTakeCorrelationMatch(claim, 's', 'scope')).toBe(true);
      expect(doesTakeCorrelationMatch(claim, 'other', 'scope')).toBe(false);
      consumeNdiTakeCorrelation(name, sequence, 1001);
      expect(claimNdiTakeCorrelation(name, 's', 'scope', 1001)).toBeNull();
    }
    expect(hasPendingNdiTakeCorrelation('audience', 's', 'scope', 1001)).toBe(false);
  });

  it('matches only the requested scope and expires old or excess pending takes', () => {
    const first = noteNdiTakeCorrelation({ kind: 'activate', slideId: 'first', outputScopeKey: 'scope', issuedAtMs: 1000 })!;
    expect(claimNdiTakeCorrelation('audience', 'first', 'other', 1000)).toBeNull();
    expect(hasPendingNdiTakeCorrelation('audience', 'first', null, 1000)).toBe(false);
    expect(doesTakeCorrelationMatch(null, 'first', 'scope')).toBe(false);
    expect(hasPendingNdiTakeCorrelation('stage', 'first', 'scope', 121001)).toBe(false);
    consumeNdiTakeCorrelation('stage', first, 121001);
    // A burst of takes retains the most recent 64 when queried.
    for (let index = 0; index < 66; index += 1) {
      noteNdiTakeCorrelation({ kind: 'take', slideId: `s${index}`, outputScopeKey: 'scope', issuedAtMs: 200000 });
    }
    expect(hasPendingNdiTakeCorrelation('audience', 's0', 'scope', 200000)).toBe(false);
    expect(hasPendingNdiTakeCorrelation('audience', 's65', 'scope', 200000)).toBe(true);
  });
});

it('publishes automation events with the expected details and tolerates non-window environments', () => {
  const live = vi.fn();
  const trigger = vi.fn();
  window.addEventListener(AUTOMATION_LIVE_SLIDE_EVENT, live);
  window.addEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
  try {
    dispatchAutomationLiveSlideEvent('slide');
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: null });
    expect(live.mock.calls[0][0].detail).toEqual({ slideId: 'slide' });
    expect(trigger.mock.calls[0][0].detail).toEqual({ triggerType: 'slide.activate', sourceId: null });
    vi.stubGlobal('window', undefined);
    expect(() => dispatchAutomationLiveSlideEvent(null)).not.toThrow();
    expect(() => dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: null })).not.toThrow();
  } finally {
    vi.unstubAllGlobals();
    window.removeEventListener(AUTOMATION_LIVE_SLIDE_EVENT, live);
    window.removeEventListener(AUTOMATION_TRIGGER_EVENT, trigger);
  }
});
