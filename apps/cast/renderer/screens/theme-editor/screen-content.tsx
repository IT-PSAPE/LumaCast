import { StagePanel } from '../../features/canvas';
import { CastResourceEditorLayout } from '../shared/cast-resource-editor-layout';
import { ThemeEditorInspectorPanel } from './inspector-panel';
import { ThemeEditorLayersPanel } from './layers-panel';
import { useThemeEditorScreen } from './screen-context';
import { ThemeFamilySection } from './theme-family-section';

export function ThemeEditorScreenContent() {
  const { actions, state } = useThemeEditorScreen();
  const allEmpty = state.themesByType.presentation.length === 0 && state.themesByType.lyric.length === 0;

  return (
    <CastResourceEditorLayout
      listPanelId="theme-list-panel"
      listPaneId="theme-list"
      layersPaneId="theme-objects"
      listTitle="Themes"
      createEntries={[
        { id: 'new-lyric-theme', label: 'New lyric theme', onSelect: () => actions.createTheme('lyric') },
        { id: 'new-presentation-theme', label: 'New presentation theme', onSelect: () => actions.createTheme('presentation') },
      ]}
      listContent={(
        <div className="flex flex-col gap-4">
          {allEmpty ? (
            <p className="px-1 text-body-sm text-tertiary">No themes yet.</p>
          ) : null}
          <ThemeFamilySection themeType="lyric" />
          <ThemeFamilySection themeType="presentation" />
        </div>
      )}
      layersContent={<ThemeEditorLayersPanel />}
      canvasContent={<StagePanel />}
      inspectorContent={<ThemeEditorInspectorPanel />}
    />
  );
}
