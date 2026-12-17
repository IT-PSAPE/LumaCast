import { OTHERWISE } from '@lumacast/automation';
import { Body, InspectorField, InspectorSection } from '@lumacast/ui';
import type { Id } from '@lumacast/kernel';
import type { DraftStep } from './automation-draft';
import { TimeField, WhenSelect } from './path-fields';
import { useAutomationEditorScreen } from './screen-context';

/** One path of a decision, or the Otherwise that follows them, which has nothing to set. */
export function PathInspector({ step, pathId }: { step: Extract<DraftStep, { kind: 'decision' }>; pathId: Id }) {
  const { actions: { updatePath } } = useAutomationEditorScreen();
  const path = pathId === OTHERWISE ? null : step.paths.find((candidate) => candidate.id === pathId);

  if (pathId === OTHERWISE) {
    return (
      <InspectorSection>
        <InspectorSection.Body>
          <Body.sm tone="muted">Runs when no other path matches.</Body.sm>
        </InspectorSection.Body>
      </InspectorSection>
    );
  }
  if (!path) return null;

  const { when } = path;
  const change = (next: typeof when) => { updatePath(step.id, path.id, next); };
  return (
    <InspectorSection>
      <InspectorSection.Body>
        <InspectorField label="When"><WhenSelect when={when} onChange={change} /></InspectorField>
        {when.kind === 'between' ? (
          <>
            <InspectorField label="From"><TimeField label="From" value={when.from} onChange={(from) => { change({ ...when, from }); }} /></InspectorField>
            <InspectorField label="To"><TimeField label="To" value={when.to} onChange={(to) => { change({ ...when, to }); }} /></InspectorField>
          </>
        ) : (
          <InspectorField label="Time"><TimeField label="Time" value={when.time} onChange={(time) => { change({ ...when, time }); }} /></InspectorField>
        )}
      </InspectorSection.Body>
    </InspectorSection>
  );
}
