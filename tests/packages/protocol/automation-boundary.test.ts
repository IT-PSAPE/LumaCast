import { describe, expect, it } from 'vitest';
import { CodecError, decodeAutomationStepsJson } from '@lumacast/protocol';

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
