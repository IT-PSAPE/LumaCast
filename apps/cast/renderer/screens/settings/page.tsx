import { useId } from 'react';
import { Broadcast, CircleHalf, Cpu, Gauge, Image, Keyboard, MonitorArrowUp, Record, Robot, SlidersHorizontal, SpeakerHigh, StackSimple, User, VideoCamera, type Icon } from '@phosphor-icons/react';
import { ArrowsDownUp, Label, ListRow, Panel } from '@lumacast/ui';
import { AccountSettingsPanel } from './account-settings-panel';
import { AppearanceSettingsPanel } from './appearance-settings-panel';
import { SystemShortcuts } from './system-shortcuts';
import { KeyboardShortcutsPanel } from './keyboard-shortcuts-panel';
import { MediaLibrarySettingsPanel } from './media-library-settings-panel';
import { AgentSettingsPanel } from './agent-settings-panel';
import { ObservabilityPanel } from '../../features/observability';
import { OutputSettingsPanel } from '../../features/outputs';
import { OverlaySettingsPanel } from '../../features/assets';
import { ImportExportPanel } from '../../features/items';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import type { SettingsTabId } from '@renderer/types/ui';
import { StreamSettingsOutlet, streamSettingsPageFor } from '../../features/stream-settings';

interface SettingsNavEntry {
  tab: SettingsTabId;
  label: string;
  Icon: Icon;
}

const NAV_GROUPS: ReadonlyArray<{ label: string; entries: readonly SettingsNavEntry[] }> = [
  { label: 'Preferences', entries: [
    { tab: 'account', label: 'Account', Icon: User },
    { tab: 'appearance', label: 'Appearance', Icon: CircleHalf },
    { tab: 'shortcuts', label: 'Shortcuts', Icon: Keyboard },
  ] },
  { label: 'Production', entries: [
    { tab: 'output', label: 'Outputs', Icon: MonitorArrowUp },
    { tab: 'overlays', label: 'Overlays', Icon: StackSimple },
    { tab: 'media', label: 'Media', Icon: Image },
  ] },
  { label: 'Stream', entries: [
    { tab: 'stream-channels', label: 'Channels', Icon: Broadcast },
    { tab: 'stream-encoding', label: 'Encoding', Icon: Cpu },
    { tab: 'stream-recording', label: 'Recording', Icon: Record },
    { tab: 'stream-video', label: 'Video', Icon: VideoCamera },
    { tab: 'stream-audio', label: 'Audio', Icon: SpeakerHigh },
    { tab: 'stream-advanced', label: 'Advanced', Icon: SlidersHorizontal },
  ] },
  { label: 'Agentic', entries: [
    { tab: 'assistant', label: 'Assistant', Icon: Robot },
  ] },
  { label: 'System', entries: [
    { tab: 'transfer', label: 'Import & Export', Icon: ArrowsDownUp },
    { tab: 'observability', label: 'Observability', Icon: Gauge },
  ] },
];

function SettingsNavGroup({ label, entries }: (typeof NAV_GROUPS)[number]) {
  const { state: { settingsTab }, actions: { setSettingsTab } } = useWorkbench();
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1">
      <Label.sm id={labelId} tone="muted" className="px-2 pt-3 pb-1">{label}</Label.sm>
      {entries.map((entry) => (
        <ListRow key={entry.tab} as="button" density="compact" selected={settingsTab === entry.tab} onClick={() => setSettingsTab(entry.tab)}>
          <ListRow.Leading><entry.Icon className="size-icon-md" aria-hidden="true" /></ListRow.Leading>
          <ListRow.Content><Label.md>{entry.label}</Label.md></ListRow.Content>
        </ListRow>
      ))}
    </div>
  );
}

export function SettingsScreen() {
  const { state: { settingsTab } } = useWorkbench();

  return (
    <section data-ui-region="settings-layout" className="h-full min-h-0 overflow-hidden">
      <SplitPanel.Panel splitId="settings-main" orientation="horizontal" className="h-full">
        <SplitPanel.Segment id="settings-left" defaultSize={240} minSize={180}>
          <Panel divider="end">
            <Panel.Body padded>
              <nav aria-label="Settings" className="flex w-full flex-col gap-1">
                {NAV_GROUPS.map((group) => <SettingsNavGroup key={group.label} {...group} />)}
              </nav>
            </Panel.Body>
          </Panel>
        </SplitPanel.Segment>

        <SplitPanel.Segment id="settings-right" fill defaultSize={960} minSize={320}>
          <main className="h-full min-h-0 overflow-auto px-6 py-5">
            <div className="mx-auto flex max-w-5xl flex-col gap-6">
              <header className="border-b border-primary pb-4">
                <h1 className="text-label-md font-semibold text-primary">Settings</h1>
              </header>
              {settingsTab === 'account' && <AccountSettingsPanel />}
              {settingsTab === 'appearance' && <AppearanceSettingsPanel />}
              {settingsTab === 'shortcuts' && <KeyboardShortcutsPanel><SystemShortcuts /></KeyboardShortcutsPanel>}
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
