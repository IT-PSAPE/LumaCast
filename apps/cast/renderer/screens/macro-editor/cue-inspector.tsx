import { InspectorField, Select } from '@lumacast/ui';
import { FieldInput } from '@renderer/components/form/field';
import { Section } from '@renderer/components/layout/inspector-section';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { CUE_KIND_LABELS } from '@lumacast/automation';
import { parseNumber } from '@renderer/utils/slides';
import { useMacroEditorScreen, type MacroEditorCueRow } from './screen-context';
import { CueTargetField } from './cue-target-field';
import type { CueFailurePolicy, CueKind, CuePayload } from '@lumacast/automation';

const CUE_KIND_OPTIONS = Object.entries(CUE_KIND_LABELS).map(([value, label]) => ({ value, label })) as Array<{ value: CueKind; label: string }>;
export function CueInspector({ row }: { row: MacroEditorCueRow }) {
  const { state: { currentMacro }, actions: { updateRowKind, updateRowPayload, updateRowFailurePolicy, updateRowDelays } } = useMacroEditorScreen();
  const { overlays, mediaAssets, stages, macros } = useProjectContent();
  const overlayOptions = overlays.map((overlay) => ({ value: overlay.id, label: overlay.name }));
  const stageOptions = stages.map((s) => ({ value: s.id, label: s.name }));
  const mediaLayerOptions = mediaAssets.filter((asset) => asset.type === 'image' || asset.type === 'video').map((asset) => ({ value: asset.id, label: `${asset.name} (${asset.type})` }));
  const videoOptions = mediaAssets.filter((asset) => asset.type === 'video').map((asset) => ({ value: asset.id, label: asset.name }));
  const audioOptions = mediaAssets.filter((asset) => asset.type === 'audio').map((asset) => ({ value: asset.id, label: asset.name }));
  // A lifecycle cue can target any macro except the one being edited (a macro
  // can't cancel itself this way), plus the "all active" wildcard.
  const macroOptions = [
    { value: '*', label: 'All active macros' },
    ...macros.filter((macro) => macro.id !== currentMacro?.id).map((macro) => ({ value: macro.id, label: macro.name })),
  ];

  const kind = row.link?.cue.kind ?? row.draftKind ?? null;
  const payload: CuePayload = row.link?.cue.payload ?? row.draftPayload ?? ({} as CuePayload);
  const failurePolicy = row.link?.cue.failurePolicy ?? row.draftFailurePolicy;

  return (
    <>
      <Section.Root>
        <Section.Body>
          <InspectorField label="Cue type">
            <Select
              value={kind ?? ''}
              onValueChange={(value) => { if (value) updateRowKind(row.localId, value as CueKind); }}
            >
              {[...(!kind ? [{ value: "", label: 'Pick a cue type…' }] : []), ...CUE_KIND_OPTIONS].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </InspectorField>
          {kind ? (
            <CueTargetField
              kind={kind}
              payload={payload}
              options={{ overlayOptions, stageOptions, mediaLayerOptions, videoOptions, audioOptions, macroOptions }}
              onChange={(next) => updateRowPayload(row.localId, next)}
            />
          ) : null}
          <InspectorField label="On failure">
            <Select
              value={failurePolicy}
              onValueChange={(value) => updateRowFailurePolicy(row.localId, value as CueFailurePolicy)}
            >
              <Select.Option value="continue">Continue</Select.Option>
              <Select.Option value="abort">Abort</Select.Option>
            </Select>
          </InspectorField>
        </Section.Body>
      </Section.Root>
      <Section.Root id="timing">
        <Section.Header>Timing</Section.Header>
        <Section.Body>
          <InspectorField label="Delay before">
            <FieldInput
              type="number"
              min={0}
              suffix="ms"
              value={row.draftDelayBeforeMs}
              onChange={(value) => { if (value.trim() !== '') updateRowDelays(row.localId, { before: parseNumber(value, row.draftDelayBeforeMs) }); }}
            />
          </InspectorField>
          <InspectorField label="Delay after">
            <FieldInput
              type="number"
              min={0}
              suffix="ms"
              value={row.draftDelayAfterMs}
              onChange={(value) => { if (value.trim() !== '') updateRowDelays(row.localId, { after: parseNumber(value, row.draftDelayAfterMs) }); }}
            />
          </InspectorField>
        </Section.Body>
      </Section.Root>
    </>
  );
}
