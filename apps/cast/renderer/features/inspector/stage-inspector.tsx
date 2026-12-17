import { useEffect, useRef, useState } from 'react';
import { ProjectorScreen } from '@phosphor-icons/react';
import { EmptyState, InspectorField, InspectorHeading, InspectorSection } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useStageEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { EntityBackgroundInspector } from './entity-background-inspector';

export function StageInspector() {
  const { setStatusText } = useCast();
  const { currentStage, updateStageDraft, nameFocusRequest } = useStageEditor();
  const { stagesById } = useProjectContent();
  const [nameDraft, setNameDraft] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!currentStage) {
      setNameDraft('');
      return;
    }
    setNameDraft(currentStage.name);
  }, [currentStage]);

  useEffect(() => {
    if (!nameFocusRequest || !nameInputRef.current) return;
    nameInputRef.current.focus();
    nameInputRef.current.select();
  }, [nameFocusRequest]);

  function handleNameChange(value: string) {
    setNameDraft(value);
  }

  function handleNameBlur() {
    if (!currentStage) return;
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === currentStage.name) return;
    updateStageDraft({ id: currentStage.id, name: trimmed });
    setStatusText('Stage renamed');
  }

  if (!currentStage) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>No stage selected.</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  return (
    <>
      <InspectorHeading icon={<ProjectorScreen />} name="Stage" />
      <InspectorSection>
        <InspectorSection.Body>
          <InspectorField label="Name">
            <FieldInput type="text" ariaLabel="Name" value={nameDraft} onChange={handleNameChange} onBlur={handleNameBlur} inputRef={nameInputRef} />
          </InspectorField>
        </InspectorSection.Body>
      </InspectorSection>
      <EntityBackgroundInspector ownerId={currentStage.id} background={stagesById.get(currentStage.id)?.background ?? null} />
    </>
  );
}
