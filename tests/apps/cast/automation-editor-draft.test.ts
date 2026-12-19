import { describe, expect, it, vi } from 'vitest';
import type { Cue, CueKind, CuePayload } from '@lumacast/automation';
import {
  draftSteps, emptyPayload, FIRST_PATH, hasCompletePayload, hasEveryCue, nextPathCondition, sameSteps, savedSteps,
  type DraftStep,
} from '../../../apps/cast/renderer/screens/automation-editor/automation-draft';
import {
  branchName, describeStep, formatElapsed, formatRemaining, formatWait, pathName, waitUnit,
} from '../../../apps/cast/renderer/screens/automation-editor/step-text';

const cue: Cue = {
  id: 'cue', kind: 'overlay.activate', payload: { overlayId: 'overlay' }, failurePolicy: 'abort',
  createdAt: '', updatedAt: '',
};
const stored = [{
  id: 'decision', kind: 'decision' as const,
  paths: [{ id: 'path', when: { kind: 'before' as const, time: '11:00' }, steps: [{ id: 'step', kind: 'cue' as const, cueId: cue.id }] }],
  otherwise: [{ id: 'wait', kind: 'wait' as const, durationMs: 1500 }],
}];

describe('automation editor working copy', () => {
  it('expands and saves nested cue references without changing the stored tree', async () => {
    const cues = new Map([[cue.id, cue]]);
    const draft = draftSteps(stored, cues);
    expect(draft[0]).toMatchObject({ paths: [{ steps: [{ id: 'step', cueKind: 'overlay.activate', failurePolicy: 'abort' }] }] });
    const ensure = vi.fn(async () => cue);
    expect(await savedSteps(draft, ensure)).toEqual(stored);
    expect(ensure).toHaveBeenCalledWith({ kind: cue.kind, payload: cue.payload, failurePolicy: 'abort' });
    expect(hasEveryCue(stored, cues)).toBe(true);
    expect(hasEveryCue(stored, new Map())).toBe(false);
    expect(draftSteps(stored, new Map())[0]).toMatchObject({ paths: [{ steps: [] }] });
    expect(stored[0].paths[0].steps).toHaveLength(1);
  });

  it('omits incomplete cues and propagates persistence failures', async () => {
    const steps: DraftStep[] = [
      { id: 'incomplete', kind: 'cue', cueKind: 'video.arm', payload: {}, failurePolicy: 'continue' },
      { id: 'clear', kind: 'cue', cueKind: 'video.clear', payload: {}, failurePolicy: 'continue' },
    ];
    const ensure = vi.fn(async () => cue);
    expect(await savedSteps(steps, ensure)).toEqual([{ id: 'clear', kind: 'cue', cueId: cue.id }]);
    expect(ensure).toHaveBeenCalledTimes(1);
    await expect(savedSteps(steps, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  });

  it('requires the correct target for each cue kind and supplies safe defaults', () => {
    const targetKinds: Array<[CueKind, CuePayload]> = [
      ['overlay.activate', { overlayId: 'x' }], ['overlay.clear', { overlayId: 'x' }],
      ['mediaLayer.set', { assetId: 'x' }], ['video.arm', { assetId: 'x' }], ['audio.arm', { assetId: 'x' }],
      ['stage.set', { stageId: 'x' }], ['layer.clear', { layer: 'media' }],
      ['flow.lifecycle', { action: 'cancel', target: '*' }],
    ];
    for (const [kind, payload] of targetKinds) {
      expect(hasCompletePayload(kind, {})).toBe(false);
      expect(hasCompletePayload(kind, payload)).toBe(true);
      expect(hasCompletePayload(kind, emptyPayload(kind))).toBe(kind === 'layer.clear' || kind === 'flow.lifecycle');
    }
    expect(hasCompletePayload('flow.lifecycle', { action: 'revert', target: '' })).toBe(false);
    expect(hasCompletePayload('video.clear', {})).toBe(true);
  });

  it('compares payloads independent of property order and derives path times around midnight', () => {
    const first: DraftStep = { id: 'cue', kind: 'cue', cueKind: 'flow.lifecycle', payload: { action: 'cancel', target: '*' }, failurePolicy: 'continue' };
    const second: DraftStep = { ...first, payload: { target: '*', action: 'cancel' } };
    expect(sameSteps([first], [second])).toBe(true);
    expect(sameSteps([first], [])).toBe(false);
    expect(nextPathCondition([])).toEqual(FIRST_PATH);
    expect(nextPathCondition([{ id: 'p', when: { kind: 'between', from: '09:00', to: '10:30' }, steps: [] }])).toEqual({ kind: 'before', time: '16:30' });
    expect(nextPathCondition([{ id: 'p', when: { kind: 'after', time: '20:00' }, steps: [] }])).toEqual({ kind: 'before', time: '23:59' });
  });

  it('formats waits, run times and path names consistently', () => {
    expect(waitUnit(90_000)).toBe('minutes');
    expect(formatWait(90_000)).toBe('1.5 min');
    expect(formatWait(1500)).toBe('1.5 s');
    expect(formatRemaining(-10)).toBe('0 s');
    expect(formatRemaining(59_001)).toBe('1:00');
    expect(formatElapsed(125_900)).toBe('2:05');
    expect(branchName(1)).toBe('Branch 2');
    const decision = draftSteps(stored, new Map([[cue.id, cue]]))[0];
    if (decision.kind !== 'decision') throw new Error('Expected decision');
    expect(pathName(decision, 'otherwise')).toBe('Otherwise');
    expect(pathName(decision, 'missing')).toBe('Path');
    expect(pathName(decision, 'path')).toContain('Before');
    expect(describeStep({ id: 'w', kind: 'wait', durationMs: 1000 }, {} as Parameters<typeof describeStep>[1])).toBe('Wait 1 s');
    expect(describeStep(decision, {} as Parameters<typeof describeStep>[1])).toBe('Decision');
  });
});
