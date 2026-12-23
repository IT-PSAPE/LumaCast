import { CUE_KIND_LABELS, type CueFailurePolicy } from '@lumacast/automation';
import { InspectorField, InspectorSection, Select } from '@lumacast/ui';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useCueContext } from '../../features/automation';
import { emptyPayload, type DraftCueStep } from './automation-draft';
import { CueTargetField } from './cue-target-field';
import { useAutomationEditorScreen } from './screen-context';
import { CUE_GROUPS } from './step-text';
import { useSlideItems } from './use-slide-items';

export function CueInspector({ step }: { step: DraftCueStep }) {
  const { state: { currentAutomation }, actions: { updateCue } } = useAutomationEditorScreen();
  const { overlays, mediaAssets, stages, automations, timers } = useProjectContent();
  const { scenes } = useCueContext();
  const slideItems = useSlideItems();
  const overlayOptions = overlays.map((overlay) => ({ value: overlay.id, label: overlay.name }));
  const stageOptions = stages.map((s) => ({ value: s.id, label: s.name }));
  const mediaLayerOptions = mediaAssets.filter((asset) => asset.type === 'image' || asset.type === 'video').map((asset) => ({ value: asset.id, label: `${asset.name} (${asset.type})` }));
  const videoOptions = mediaAssets.filter((asset) => asset.type === 'video').map((asset) => ({ value: asset.id, label: asset.name }));
  const audioOptions = mediaAssets.filter((asset) => asset.type === 'audio').map((asset) => ({ value: asset.id, label: asset.name }));
  // A countdown to a time of day runs by itself.
  const timerOptions = timers.filter((timer) => timer.kind !== 'countdown-to-time').map((timer) => ({ value: timer.id, label: timer.name }));
  // A lifecycle cue can target any automation except the one being edited (an automation
  // can't cancel itself this way), plus the "all active" wildcard.
  const automationOptions = [
    { value: '*', label: 'All active automations' },
    ...automations.filter((automation) => automation.id !== currentAutomation?.id).map((automation) => ({ value: automation.id, label: automation.name })),
  ];

  return (
    <InspectorSection>
      <InspectorSection.Body>
        <InspectorField label="Cue type">
          <Select value={step.cueKind} onValueChange={(cueKind) => { updateCue(step.id, { cueKind, payload: emptyPayload(cueKind) }); }}>
            {CUE_GROUPS.map(({ label, kinds }) => (
              <Select.Group key={label} label={label}>
                {kinds.map((kind) => <Select.Option key={kind} value={kind}>{CUE_KIND_LABELS[kind]}</Select.Option>)}
              </Select.Group>
            ))}
          </Select>
        </InspectorField>
        <CueTargetField
          kind={step.cueKind}
          payload={step.payload}
          options={{ overlayOptions, stageOptions, mediaLayerOptions, videoOptions, audioOptions, automationOptions, timerOptions, slideItems, scenes: scenes ?? null }}
          onChange={(payload) => { updateCue(step.id, { payload }); }}
        />
        <InspectorField label="On failure">
          <Select value={step.failurePolicy} onValueChange={(failurePolicy: CueFailurePolicy) => { updateCue(step.id, { failurePolicy }); }}>
            <Select.Option value="continue">Continue</Select.Option>
            <Select.Option value="abort">Abort</Select.Option>
          </Select>
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
