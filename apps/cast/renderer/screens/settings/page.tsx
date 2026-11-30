import { Label, ListRow, Panel } from '@lumacast/ui';
import { AppearanceSettingsPanel } from './appearance-settings-panel';
import { MediaLibrarySettingsPanel } from './media-library-settings-panel';
import { AgentSettingsPanel } from './agent-settings-panel';
import { ObservabilityPanel } from '../../features/observability';
import { OutputSettingsPanel } from '../../features/playback';
import { OverlaySettingsPanel } from '../../features/assets';
import { ImportExportPanel } from '../../features/items';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { useWorkbench } from '@renderer/contexts/workbench-context';

export function SettingsScreen() {
  const { state: { settingsTab }, actions: { setSettingsTab } } = useWorkbench();

  return (
    <section data-ui-region="settings-layout" className="h-full min-h-0 overflow-hidden">
      <SplitPanel.Panel splitId="settings-main" orientation="horizontal" className="h-full">
        <SplitPanel.Segment id="settings-left" defaultSize={240} minSize={180}>
          <Panel divider="end">
            <Panel.Body padded>
              <nav aria-label="Settings" className="flex w-full flex-col gap-1">
                <ListRow as="button" density="compact" selected={settingsTab === 'appearance'} onClick={() => setSettingsTab('appearance')}>
                  <ListRow.Content><Label.sm>Appearance</Label.sm></ListRow.Content>
                </ListRow>
                <ListRow as="button" density="compact" selected={settingsTab === 'output'} onClick={() => setSettingsTab('output')}>
                  <ListRow.Content><Label.sm>Output</Label.sm></ListRow.Content>
                </ListRow>
                <ListRow as="button" density="compact" selected={settingsTab === 'overlays'} onClick={() => setSettingsTab('overlays')}>
                  <ListRow.Content><Label.sm>Overlays</Label.sm></ListRow.Content>
                </ListRow>
                <ListRow as="button" density="compact" selected={settingsTab === 'media'} onClick={() => setSettingsTab('media')}>
                  <ListRow.Content><Label.sm>Media</Label.sm></ListRow.Content>
                </ListRow>
                <ListRow as="button" density="compact" selected={settingsTab === 'assistant'} onClick={() => setSettingsTab('assistant')}>
                  <ListRow.Content><Label.sm>Assistant</Label.sm></ListRow.Content>
                </ListRow>
                <ListRow as="button" density="compact" selected={settingsTab === 'observability'} onClick={() => setSettingsTab('observability')}>
                  <ListRow.Content><Label.sm>Observability</Label.sm></ListRow.Content>
                </ListRow>
                <ListRow as="button" density="compact" selected={settingsTab === 'transfer'} onClick={() => setSettingsTab('transfer')}>
                  <ListRow.Content><Label.sm>Import &amp; Export</Label.sm></ListRow.Content>
                </ListRow>
              </nav>
            </Panel.Body>
          </Panel>
        </SplitPanel.Segment>

        <SplitPanel.Segment id="settings-right" fill defaultSize={960} minSize={320}>
          <main className="h-full min-h-0 overflow-auto px-6 py-5">
            <div className="mx-auto flex max-w-5xl flex-col gap-6">
              <header className="border-b border-primary pb-4">
                <h1 className="text-lg font-semibold text-primary">Settings</h1>
              </header>
              {settingsTab === 'appearance' && <AppearanceSettingsPanel />}
              {settingsTab === 'output' && <OutputSettingsPanel />}
              {settingsTab === 'overlays' && <OverlaySettingsPanel />}
              {settingsTab === 'media' && <MediaLibrarySettingsPanel />}
              {settingsTab === 'assistant' && <AgentSettingsPanel />}
              {settingsTab === 'observability' && <ObservabilityPanel />}
              {settingsTab === 'transfer' && <ImportExportPanel />}
            </div>
          </main>
        </SplitPanel.Segment>
      </SplitPanel.Panel>
    </section>
  );
}
