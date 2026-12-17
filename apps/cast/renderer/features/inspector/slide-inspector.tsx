import { useEffect, useRef, useState } from 'react';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useOverlayEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { Stack } from '@phosphor-icons/react';
import { EmptyState, InspectorField, InspectorHeading, InspectorSection, Select } from '@lumacast/ui';

export function SlideInspector() {
  const { setStatusText } = useCast();
  const { currentOverlay, updateOverlayDraft, nameFocusRequest } = useOverlayEditor();
  const { state: { workbenchMode } } = useWorkbench();
  const isOverlayEdit = workbenchMode === 'overlay-editor';
  const [overlayNameDraft, setOverlayNameDraft] = useState('');
  const [transitionKindDraft, setTransitionKindDraft] = useState('none');
  const [transitionDurationDraft, setTransitionDurationDraft] = useState('0');
  const [autoClearDurationDraft, setAutoClearDurationDraft] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!nameFocusRequest || !nameInputRef.current) return;
    nameInputRef.current.focus();
    nameInputRef.current.select();
  }, [nameFocusRequest]);

  useEffect(() => {
    if (!currentOverlay) {
      setOverlayNameDraft('');
      setTransitionKindDraft('none');
      setTransitionDurationDraft('0');
      setAutoClearDurationDraft('');
      return;
    }

    setOverlayNameDraft(currentOverlay.name);
    setTransitionKindDraft(currentOverlay.animation.kind === 'dissolve' ? 'dissolve' : 'none');
    setTransitionDurationDraft(String(currentOverlay.animation.durationMs));
    setAutoClearDurationDraft(
      currentOverlay.animation.autoClearDurationMs == null
        ? ''
        : String(currentOverlay.animation.autoClearDurationMs),
    );
  }, [currentOverlay]);

  function handleOverlayNameChange(value: string) {
    setOverlayNameDraft(value);
  }

  // Select has no blur hook, so a kind change commits immediately with the new value.
  function handleTransitionKindChange(value: string) {
    setTransitionKindDraft(value);
    commitOverlaySettings(value);
  }

  function handleTransitionDurationChange(value: string) {
    setTransitionDurationDraft(value);
  }

  function handleAutoClearDurationChange(value: string) {
    setAutoClearDurationDraft(value);
  }

  function handleOverlaySettingsBlur() {
    commitOverlaySettings(transitionKindDraft);
  }

  function commitOverlaySettings(kind: string) {
    if (!currentOverlay) return;

    const nextName = overlayNameDraft.trim() || currentOverlay.name;
    const nextTransitionKind = kind === 'dissolve' ? 'dissolve' : 'none';
    const nextDurationMs = Math.max(0, Number.parseInt(transitionDurationDraft || '0', 10) || 0);
    const nextAutoClearDurationMs = autoClearDurationDraft.trim() === ''
      ? null
      : Math.max(0, Number.parseInt(autoClearDurationDraft, 10) || 0);

    const hasNameChanged = nextName !== currentOverlay.name;
    const hasTransitionChanged = nextTransitionKind !== currentOverlay.animation.kind
      || nextDurationMs !== currentOverlay.animation.durationMs
      || nextAutoClearDurationMs !== (currentOverlay.animation.autoClearDurationMs ?? null);

    if (!hasNameChanged && !hasTransitionChanged) return;

    updateOverlayDraft({
      id: currentOverlay.id,
      name: nextName,
      animation: {
        kind: nextTransitionKind,
        durationMs: nextDurationMs,
        autoClearDurationMs: nextAutoClearDurationMs,
      },
    });
    setStatusText('Overlay settings updated');
  }

  if (isOverlayEdit && !currentOverlay) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>No overlay selected.</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  return (
    isOverlayEdit && currentOverlay ? (
      <>
        <InspectorHeading icon={<Stack />} name="Overlay" />

        <InspectorSection>
          <InspectorSection.Body>
            <InspectorField label="Name">
              <FieldInput
                type="text"
                ariaLabel="Name"
                value={overlayNameDraft}
                onChange={handleOverlayNameChange}
                onBlur={handleOverlaySettingsBlur}
                inputRef={nameInputRef}
              />
            </InspectorField>
          </InspectorSection.Body>
        </InspectorSection>

        <InspectorSection id="transition">
          <InspectorSection.Header>Transition</InspectorSection.Header>
          <InspectorSection.Body>
            <InspectorField label="Style">
              <Select value={transitionKindDraft} onValueChange={handleTransitionKindChange} className="w-full">
                <Select.Option value="none">Cut</Select.Option>
                <Select.Option value="dissolve">Dissolve</Select.Option>
              </Select>
            </InspectorField>
            <InspectorField label="Duration">
              <FieldInput
                type="number"
                suffix="ms"
                ariaLabel="Duration"
                value={transitionDurationDraft}
                onChange={handleTransitionDurationChange}
                onBlur={handleOverlaySettingsBlur}
                min={0}
                step={50}
              />
            </InspectorField>
            <InspectorField label="Auto clear">
              <FieldInput
                type="number"
                suffix="ms"
                ariaLabel="Auto clear"
                placeholder="Never"
                value={autoClearDurationDraft}
                onChange={handleAutoClearDurationChange}
                onBlur={handleOverlaySettingsBlur}
                min={0}
                step={50}
              />
            </InspectorField>
          </InspectorSection.Body>
        </InspectorSection>
      </>
    ) : null
  );
}
