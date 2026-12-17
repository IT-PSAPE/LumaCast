import { InspectorField, InspectorSection } from '@lumacast/ui';
import type { WaitStep } from '@lumacast/automation';
import { useAutomationEditorScreen } from './screen-context';
import { WaitFields } from './wait-fields';

export function WaitInspector({ step }: { step: WaitStep }) {
  const { actions: { updateWait } } = useAutomationEditorScreen();
  return (
    <InspectorSection>
      <InspectorSection.Body>
        <InspectorField label="Duration">
          <WaitFields durationMs={step.durationMs} onChange={(ms) => { updateWait(step.id, ms); }} />
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
