import { useEffect, useMemo, useState } from 'react';
import { getItemTypeLabel } from '@lumacast/composition';
import { MusicNotes, Presentation } from '@phosphor-icons/react';
import { Button, EmptyState, InspectorField, InspectorHeading, InspectorSection, Label, Select, useConfirm, LinkBreak } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { useCast } from '../../contexts/app-context';
import { useNavigation } from '../../contexts/navigation-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { useThemeEditor } from '../../contexts/asset-editor/asset-editor-context';

const NO_TEMPLATE_VALUE = '';

export function ItemInspector() {
  const { currentItemRef, currentItem, renameItem } = useNavigation();
  const {
    presentationThemes, lyricThemes,
    presentationThemesById, lyricThemesById,
  } = useProjectContent();
  const { applyThemeToTarget, detachThemeFromItem } = useThemeEditor();
  const { setStatusText } = useCast();
  const confirm = useConfirm();
  const [titleDraft, setTitleDraft] = useState('');

  // The item types each theme against their own table (D2: no
  // capability matrix left to check — which table an id lives in already
  // says what it can theme), so the inspector just picks the one array/map
  // matching the current item's type.
  const compatibleThemes = useMemo(() => {
    if (!currentItemRef) return [];
    if (currentItemRef.type === 'presentation') return presentationThemes;
    return lyricThemes;
  }, [currentItemRef, lyricThemes, presentationThemes]);

  const assignedTheme = useMemo(() => {
    if (!currentItem?.themeId || !currentItemRef) return null;
    const byId = currentItemRef.type === 'presentation'
      ? presentationThemesById
      : lyricThemesById;
    return byId.get(currentItem.themeId) ?? null;
  }, [currentItem, currentItemRef, lyricThemesById, presentationThemesById]);

  const themeOptions = useMemo(() => [
    { value: NO_TEMPLATE_VALUE, label: 'Select a theme…' },
    ...compatibleThemes.map((theme) => ({ value: theme.id, label: theme.name })),
  ], [compatibleThemes]);

  useEffect(() => {
    if (!currentItem) {
      setTitleDraft('');
      return;
    }
    setTitleDraft(currentItem.title);
  }, [currentItem]);

  function handleTitleChange(value: string) {
    setTitleDraft(value);
  }

  function handleTitleBlur() {
    if (!currentItemRef || !currentItem) return;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === currentItem.title) return;
    // renameItem rejects when the item no
    // longer exists (#214), which this blur commit can race with a concurrent
    // delete. mutatePatch has already reported the failure, so absorb the
    // rethrow here.
    void renameItem(currentItemRef, trimmed).catch(() => undefined);
  }

  async function handleResetToTheme() {
    if (!currentItem?.themeId || !currentItemRef) return;
    const ok = await confirm({
      title: `Reset "${currentItem.title}" to theme?`,
      description: 'This replaces every slide’s content with the theme’s elements. Elements you added yourself will be removed.',
      confirmLabel: 'Reset',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await applyThemeToTarget(currentItem.themeId, { type: 'item', itemRef: currentItemRef });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(`Failed to reset to theme: ${message}`);
    }
  }

  async function handleApplyTheme(themeId: string) {
    if (!currentItemRef || themeId === NO_TEMPLATE_VALUE) return;
    try {
      await applyThemeToTarget(themeId, { type: 'item', itemRef: currentItemRef });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(`Failed to apply theme: ${message}`);
    }
  }

  async function handleDetachTheme() {
    if (!currentItemRef) return;
    try {
      await detachThemeFromItem(currentItemRef);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(`Failed to detach theme: ${message}`);
    }
  }

  if (!currentItemRef || !currentItem) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>No item selected.</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  const itemLabel = getItemTypeLabel(currentItemRef.type);
  const hasThemeId = Boolean(currentItem.themeId);

  return (
    <>
      <InspectorHeading icon={currentItemRef.type === 'presentation' ? <Presentation /> : <MusicNotes />} name={itemLabel} />

      <InspectorSection>
        <InspectorSection.Body>
          <InspectorField label="Name">
            <FieldInput type="text" ariaLabel="Name" value={titleDraft} onChange={handleTitleChange} onBlur={handleTitleBlur} />
          </InspectorField>
          {assignedTheme ? (
            <>
              <InspectorField label="Theme">
                <Label.sm tone="primary" className="min-w-0 truncate" title={assignedTheme.name}>{assignedTheme.name}</Label.sm>
              </InspectorField>
              <InspectorSection.Row>
                <Button onClick={() => { void handleResetToTheme(); }} className="min-w-0 flex-1">Reset to theme</Button>
                <Button.Icon variant="ghost" size="md" label="Remove theme" onClick={handleDetachTheme}>
                  <LinkBreak className="size-icon-md" />
                </Button.Icon>
              </InspectorSection.Row>
            </>
          ) : hasThemeId ? (
            <>
              <InspectorField label="Theme">
                <Select value={NO_TEMPLATE_VALUE} onValueChange={handleApplyTheme} className="w-full">
                  {themeOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                </Select>
              </InspectorField>
              <Label.sm tone="muted">Assigned theme unavailable.</Label.sm>
              <InspectorSection.Row>
                <Button onClick={handleDetachTheme} className="min-w-0 flex-1">Remove theme</Button>
              </InspectorSection.Row>
            </>
          ) : compatibleThemes.length === 0 ? (
            <InspectorField label="Theme">
              <Label.sm tone="muted">No compatible themes available.</Label.sm>
            </InspectorField>
          ) : (
            <InspectorField label="Theme">
              <Select value={NO_TEMPLATE_VALUE} onValueChange={handleApplyTheme} className="w-full">
                {themeOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </InspectorField>
          )}
        </InspectorSection.Body>
      </InspectorSection>
    </>
  );
}
