import type { ThemeOwnerType } from '@lumacast/composition';
import { useThemeEditor } from '@renderer/contexts/asset-editor/asset-editor-context';
import { ResourceList } from '../shared/resource-list';
import { ResourceListItem } from '../shared/resource-list-item';
import { useThemeEditorScreen } from './screen-context';

export function ThemeFamilyList({
  themeType,
  themes,
}: {
  themeType: ThemeOwnerType;
  themes: ReturnType<typeof useThemeEditorScreen>['state']['themes'];
}) {
  const { state, actions } = useThemeEditorScreen();
  const { reorderTheme, duplicateTheme, deleteTheme, requestNameFocus } = useThemeEditor();
  return (
    <ResourceList
      items={themes}
      currentId={state.currentThemeId}
      scope={`theme-editor:${themeType}`}
      ariaLabel={themeType}
      reorder={reorderTheme}
      onOpen={(id) => actions.selectTheme(themeType, id)}
      renderRow={(theme, row) => (
        <ResourceListItem
          {...row}
          id={theme.id}
          name={theme.name}
          noun="theme"
          preview={{ width: theme.width, height: theme.height, background: theme.background ?? null, elements: theme.elements }}
          onDuplicate={duplicateTheme}
          onDelete={deleteTheme}
          onRename={requestNameFocus}
          renameOnDoubleClick
        />
      )}
    />
  );
}
