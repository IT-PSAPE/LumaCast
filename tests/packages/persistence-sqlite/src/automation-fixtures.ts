// Shared step trees and legacy rows for the automation storage tests (ADR-0149).
// Only the cues cue-1, cue-2 and cue-3 are used, so every maximal fixture that
// seeds those can seed these automations.
import type { AutomationStep } from '../../../../packages/automation/src';

export const FIXTURE_AUTOMATION_1_STEPS: AutomationStep[] = [
  { id: 'step-1', kind: 'cue', cueId: 'cue-1' },
  { id: 'step-2', kind: 'wait', durationMs: 750 },
  { id: 'step-3', kind: 'cue', cueId: 'cue-2' },
];

/** A parallel nested inside a decision, with a cue and a wait in the branches. */
export const FIXTURE_AUTOMATION_2_STEPS: AutomationStep[] = [
  {
    id: 'step-4',
    kind: 'decision',
    paths: [
      {
        id: 'path-1',
        when: { kind: 'between', from: '22:00', to: '06:00' },
        steps: [
          {
            id: 'step-5',
            kind: 'parallel',
            branches: [
              { id: 'branch-1', steps: [{ id: 'step-6', kind: 'cue', cueId: 'cue-3' }] },
              { id: 'branch-2', steps: [{ id: 'step-7', kind: 'wait', durationMs: 100 }, { id: 'step-8', kind: 'cue', cueId: 'cue-1' }] },
            ],
          },
        ],
      },
    ],
    otherwise: [{ id: 'step-9', kind: 'cue', cueId: 'cue-2' }],
  },
];

/** The same steps with every id removed, for comparing trees whose ids were generated. */
export function stripStepIds(steps: readonly AutomationStep[]): unknown[] {
  return steps.map((step) => {
    switch (step.kind) {
      case 'cue': return { kind: 'cue', cueId: step.cueId };
      case 'wait': return { kind: 'wait', durationMs: step.durationMs };
      case 'parallel': return { kind: 'parallel', branches: step.branches.map((branch) => ({ steps: stripStepIds(branch.steps) })) };
      case 'decision': return {
        kind: 'decision',
        paths: step.paths.map((path) => ({ when: path.when, steps: stripStepIds(path.steps) })),
        otherwise: stripStepIds(step.otherwise),
      };
    }
  });
}

const LEGACY_T0 = '2026-01-01T00:00:00.000Z';

/**
 * Schema 37 and older stored an automation as `actions` plus one `action_steps`
 * row per cue, each with a delay before and after. These rows belong to
 * `automation-1` and `automation-2` of the maximal fixtures; step-4 has no cue.
 */
export const LEGACY_ACTION_STEPS = [
  { id: 'step-1', action_id: 'automation-1', kind: 'overlay.activate', payload_json: JSON.stringify({ overlayId: 'overlay-1' }), failure_policy: 'continue', cue_id: 'cue-1', order_index: 0, delay_before_ms: 0, delay_after_ms: 250, created_at: LEGACY_T0, updated_at: LEGACY_T0 },
  { id: 'step-2', action_id: 'automation-1', kind: 'mediaLayer.set', payload_json: JSON.stringify({ assetId: 'video-1' }), failure_policy: 'abort', cue_id: 'cue-2', order_index: 1, delay_before_ms: 500, delay_after_ms: 0, created_at: LEGACY_T0, updated_at: LEGACY_T0 },
  { id: 'step-3', action_id: 'automation-2', kind: 'flow.lifecycle', payload_json: JSON.stringify({ action: 'cancel', target: '*' }), failure_policy: 'continue', cue_id: 'cue-3', order_index: 1, delay_before_ms: 0, delay_after_ms: 0, created_at: LEGACY_T0, updated_at: LEGACY_T0 },
  { id: 'step-4', action_id: 'automation-2', kind: 'layer.clear', payload_json: JSON.stringify({ layer: 'media' }), failure_policy: 'continue', cue_id: null, order_index: 0, delay_before_ms: 100, delay_after_ms: 100, created_at: LEGACY_T0, updated_at: LEGACY_T0 },
];

/** What the conversion makes of LEGACY_ACTION_STEPS, ids aside. A step without a cue is dropped, delays and all. */
export const LEGACY_EXPECTED_STEPS: Record<string, unknown[]> = {
  'automation-1': [
    { kind: 'cue', cueId: 'cue-1' },
    { kind: 'wait', durationMs: 250 },
    { kind: 'wait', durationMs: 500 },
    { kind: 'cue', cueId: 'cue-2' },
  ],
  'automation-2': [{ kind: 'cue', cueId: 'cue-3' }],
};

type Row = Record<string, unknown>;

/**
 * The tables of a schema 37 document, made from the tables of a current one:
 * `automations` becomes `actions` plus LEGACY_ACTION_STEPS, and automation
 * trigger targets are called `macro` again. Steps are only kept for automations that exist.
 */
export function toSchema37Tables(tables: Record<string, unknown>): Record<string, Row[]> {
  const { automations, trigger_bindings: bindings, ...rest } = tables as { automations: Row[]; trigger_bindings: Row[] } & Record<string, Row[]>;
  return {
    ...rest,
    actions: automations.map(({ steps_json: _stepsJson, ...row }) => row),
    action_steps: LEGACY_ACTION_STEPS
      .filter((row) => automations.some((automation) => automation.id === row.action_id))
      .map((row) => ({ ...row })),
    trigger_bindings: bindings.map((row) => (row.target_type === 'automation' ? { ...row, target_type: 'macro' } : row)),
  };
}
