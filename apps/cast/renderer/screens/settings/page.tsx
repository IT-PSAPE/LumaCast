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
import type { SettingsTabId } from '@renderer/types/ui';
import { STREAM_SETTINGS_ENTRIES, StreamSettingsOutlet, streamSettingsPageFor } from '../../features/stream-settings';

const CAST_ENTRIES: ReadonlyArray<{ tab: SettingsTabId; label: string }> = [
  { tab: 'appearance', label: 'Appearance' },
  { tab: 'output', label: 'Output' },
  { tab: 'overlays', label: 'Overlays' },
  { tab: 'media', label: 'Media' },
  { tab: 'assistant', label: 'Assistant' },
  { tab: 'observability', label: 'Observability' },
  { tab: 'transfer', label: 'Import & Export' },
];

function SettingsNavRow({ label, selected, onSelect }: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <ListRow as="button" density="compact" selected={selected} onClick={onSelect}>
      <ListRow.Content><Label.sm>{label}</Label.sm></ListRow.Content>
    </ListRow>
  );
}

export function SettingsScreen() {
  const { state: { settingsTab }, actions: { setSettingsTab } } = useWorkbench();

  return (
    <section data-ui-region="settings-layout" className="h-full min-h-0 overflow-hidden">
      <SplitPanel.Panel splitId="settings-main" orientation="horizontal" className="h-full">
        <SplitPanel.Segment id="settings-left" defaultSize={240} minSize={180}>
          <Panel divider="end">
            <Panel.Body padded>
              <nav aria-label="Settings" className="flex w-full flex-col gap-1">
                {CAST_ENTRIES.map((entry) => (
                  <SettingsNavRow key={entry.tab} label={entry.label} selected={settingsTab === entry.tab} onSelect={() => setSettingsTab(entry.tab)} />
                ))}
                <div role="group" aria-labelledby="settings-stream-group" className="flex flex-col gap-1">
                  <Label.xs id="settings-stream-group" tone="muted" className="px-2 pt-3 pb-1">Stream</Label.xs>
                  {STREAM_SETTINGS_ENTRIES.map((entry) => (
                    <SettingsNavRow key={entry.tab} label={entry.label} selected={settingsTab === entry.tab} onSelect={() => setSettingsTab(entry.tab)} />
                  ))}
                </div>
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
              {streamSettingsPageFor(settingsTab) !== null && <StreamSettingsOutlet />}
            </div>
          </main>
        </SplitPanel.Segment>
      </SplitPanel.Panel>
    </section>
  );
}
