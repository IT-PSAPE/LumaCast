import { useEffect, useRef, useState } from 'react';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useOverlayEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { Stack } from '@phosphor-icons/react';
import { EmptyState, InspectorField, InspectorHeading, InspectorSection, Select } from '@lumacast/ui';
import { BackgroundControls } from './background-controls';

export function SlideInspector() {
  const { setStatusText } = useCast();
  const { currentOverlay, updateOverlayDraft, nameFocusRequest } = useOverlayEditor();
  const { state: { workbenchMode } } = useWorkbench();
  const isOverlayEdit = workbenchMode === 'overlay-editor';
  const [overlayNameDraft, setOverlayNameDraft] = useState('');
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
      setTransitionDurationDraft('0');
      setAutoClearDurationDraft('');
      return;
    }

    setOverlayNameDraft(currentOverlay.name);
    setTransitionDurationDraft(String(currentOverlay.animation.durationMs));
    setAutoClearDurationDraft(
      currentOverlay.animation.autoClearDurationMs == null
        ? ''
        : String(currentOverlay.animation.autoClearDurationMs),
    );
  }, [currentOverlay]);

  function handleOverlayNameBlur() {
    const name = overlayNameDraft.trim();
    if (!currentOverlay || !name || name === currentOverlay.name) return;
    updateOverlayDraft({ id: currentOverlay.id, name });
    setStatusText('Overlay settings updated');
  }

  function handleTransitionKindChange(value: string) {
    if (!currentOverlay || value === currentOverlay.animation.kind) return;
    if (value !== 'none' && value !== 'dissolve' && value !== 'fade' && value !== 'pulse') return;
    updateOverlayDraft({ id: currentOverlay.id, animation: { ...currentOverlay.animation, kind: value } });
    setStatusText('Overlay settings updated');
  }

  function handleTransitionDurationChange(value: string) {
    setTransitionDurationDraft(value);
  }

  function handleAutoClearDurationChange(value: string) {
    setAutoClearDurationDraft(value);
  }

  function handleDurationBlur() {
    if (!currentOverlay) return;

    const nextDurationMs = Math.max(0, Number.parseInt(transitionDurationDraft || '0', 10) || 0);
    const nextAutoClearDurationMs = autoClearDurationDraft.trim() === ''
      ? null
      : Math.max(0, Number.parseInt(autoClearDurationDraft, 10) || 0);

    if (nextDurationMs === currentOverlay.animation.durationMs
      && nextAutoClearDurationMs === (currentOverlay.animation.autoClearDurationMs ?? null)) return;

    updateOverlayDraft({
      id: currentOverlay.id,
      animation: {
        ...currentOverlay.animation,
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
                onChange={setOverlayNameDraft}
                onBlur={handleOverlayNameBlur}
                inputRef={nameInputRef}
              />
            </InspectorField>
          </InspectorSection.Body>
        </InspectorSection>

        <InspectorSection id="transition">
          <InspectorSection.Header>Transition</InspectorSection.Header>
          <InspectorSection.Body>
            <InspectorField label="Style">
              <Select value={currentOverlay.animation.kind} onValueChange={handleTransitionKindChange} className="w-full">
                <Select.Option value="none">Cut</Select.Option>
                <Select.Option value="dissolve">Dissolve</Select.Option>
                <Select.Option value="fade">Fade</Select.Option>
                <Select.Option value="pulse">Pulse</Select.Option>
              </Select>
            </InspectorField>
            <InspectorField label="Duration">
              <FieldInput
                type="number"
                suffix="ms"
                ariaLabel="Duration"
                value={transitionDurationDraft}
                onChange={handleTransitionDurationChange}
                onBlur={handleDurationBlur}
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
                onBlur={handleDurationBlur}
                min={0}
                step={50}
              />
            </InspectorField>
          </InspectorSection.Body>
        </InspectorSection>
        <BackgroundControls
          title="Background"
          background={currentOverlay.background ?? null}
          onChange={(background) => updateOverlayDraft({ id: currentOverlay.id, background })}
        />
      </>
    ) : null
  );
}
