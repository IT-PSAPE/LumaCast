import { describe, expect, it } from 'vitest';
import { ACTION_SCHEMAS, CodecError, decodeAutomationStepsJson, decodeCuePayload, decodeTriggerBindingCreateInput } from '@lumacast/protocol';

describe('stored automation steps', () => {
  const context = { boundary: 'persisted', operation: 'listAutomations', path: 'automation.steps_json' };

  it('reports malformed JSON and duplicate nested ids at the stored-data boundary', () => {
    expect(() => decodeAutomationStepsJson('{', context)).toThrow(CodecError);
    const steps = [
      { id: 'same', kind: 'wait', durationMs: 100 },
      { id: 'same', kind: 'cue', cueId: 'cue' },
    ];
    expect(() => decodeAutomationStepsJson(JSON.stringify(steps), context))
      .toThrow(/persisted\/listAutomations.*steps_json\[1\]\.id.*duplicate id/);
  });
});

describe('cue payloads and triggers from outside', () => {
  const context = { boundary: 'ipc', operation: 'createCue', path: 'payload' };
  const fromAgent = (payload: unknown) => ACTION_SCHEMAS['cue.create'].params.decode({ kind: 'slide.next', payload }, context);
  const source = { sourceId: 'cam', name: 'Camera', sceneId: 'wide', sceneName: 'Wide' };

  it.each([
    { slideId: 'one' }, { timerId: 'sermon' }, { output: 'youtube' }, { sceneId: 'wide', name: 'Wide' }, source, {},
  ])('takes %j', (payload) => {
    expect(decodeCuePayload(payload, context)).toEqual(payload);
    expect(fromAgent(payload)).toMatchObject({ payload });
  });

  it.each([
    [{ output: 'twitch' }, /output/],
    [{ sceneId: 'wide' }, /name/],
    [{ sourceId: 'cam', name: 'Camera' }, /sceneId/],
    [{ ...source, volume: 1 }, /unknown cue payload key/],
    [{ timerId: 'sermon', slideId: 'one' }, /exactly one payload discriminator/],
    [{ timerId: 'sermon', name: 'Sermon' }, /unknown cue payload key/],
  ])('refuses %j', (payload, message) => {
    expect(() => decodeCuePayload(payload, context)).toThrow(message);
    expect(() => fromAgent(payload)).toThrow();
  });

  it('refuses a trigger that could never fire', () => {
    const input = { triggerType: 'clock.time', sourceId: null, targetType: 'automation', targetId: 'auto', config: { time: '13:00', days: [0] } };
    expect(decodeTriggerBindingCreateInput(input, context)).toEqual(input);
    expect(() => decodeTriggerBindingCreateInput({ ...input, config: {} }, context)).toThrow(/HH:mm/);
    expect(() => decodeTriggerBindingCreateInput({ ...input, triggerType: 'timer.ended' }, context)).toThrow(/sourceId/);
  });
});
