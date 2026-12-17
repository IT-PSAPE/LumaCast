import { useEffect, useRef, useState } from 'react';
import type { SlideBackground } from '@lumacast/composition';
import { Palette } from '@phosphor-icons/react';
import { EmptyState, InspectorField, InspectorHeading, InspectorSection } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useThemeEditor } from '../../contexts/asset-editor/asset-editor-context';
import { EntityBackgroundInspector } from './entity-background-inspector';

export function ThemeInspector() {
  const { setStatusText } = useCast();
  const { currentTheme, renameTheme, updateThemeDraft, nameFocusRequest } = useThemeEditor();
  const [nameDraft, setNameDraft] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!currentTheme) {
      setNameDraft('');
      return;
    }
    setNameDraft(currentTheme.name);
  }, [currentTheme]);

  useEffect(() => {
    if (!nameFocusRequest || !nameInputRef.current) return;
    nameInputRef.current.focus();
    nameInputRef.current.select();
  }, [nameFocusRequest]);

  function handleNameChange(value: string) {
    setNameDraft(value);
  }

  function handleNameBlur() {
    if (!currentTheme) return;
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === currentTheme.name) return;
    renameTheme(currentTheme.id, trimmed);
    setStatusText('Theme renamed');
  }

  function handleBackgroundChange(background: SlideBackground | null) {
    if (!currentTheme) return;
    updateThemeDraft({ id: currentTheme.id, background });
  }

  if (!currentTheme) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>No theme selected.</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  return (
    <>
      <InspectorHeading icon={<Palette />} name="Theme" />
      <InspectorSection>
        <InspectorSection.Body>
          <InspectorField label="Name">
            <FieldInput type="text" ariaLabel="Name" value={nameDraft} onChange={handleNameChange} onBlur={handleNameBlur} inputRef={nameInputRef} />
          </InspectorField>
        </InspectorSection.Body>
      </InspectorSection>
      <EntityBackgroundInspector ownerId={currentTheme.id} background={currentTheme.background ?? null} onChange={handleBackgroundChange} />
    </>
  );
}
