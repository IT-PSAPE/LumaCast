import { Body, Button, Separator } from '@lumacast/ui';
import { AppsSection } from './apps-section';
import { ChatSection, DefaultModelRow } from './chat-section';
import { FoldersSection } from './folders-section';
import { InstructionsSection } from './instructions-section';
import { PermissionsSection } from './permissions-section';
import { SectionTitles } from './setting-parts';
import type { SettingsPart } from './settings-part';
import { useAssistantSettings } from './use-assistant-settings';

/** Settings › Assistant, the same in every app: all on one page, or one `part` for an app that gives each its own. */
export function AssistantSettings({ part }: { part?: SettingsPart }) {
  const { config, statuses, acceptStatuses, mcpStatus, setMcpStatus, loadError, load, changeConfig } = useAssistantSettings();

  if (loadError !== null) {
    return (
      <div role="alert" className="flex items-center gap-3">
        <Body.sm tone="secondary">Couldn’t load the assistant’s settings.</Body.sm>
        <Button size="md" onClick={() => void load()}>Retry</Button>
      </div>
    );
  }
  if (!config || !mcpStatus) return <Body.sm tone="muted">Loading…</Body.sm>;

  const chat = { config, statuses, changeConfig };

  if (part === 'chat') {
    return (
      <div className="flex max-w-190 flex-col gap-6">
        <DefaultModelRow {...chat} />
        <Separator />
        <InstructionsSection config={config} changeConfig={changeConfig} />
      </div>
    );
  }
  if (part) {
    return (
      <SectionTitles value={false}>
        <div className="max-w-190">
          {part === 'providers' ? <ChatSection {...chat} onStatuses={acceptStatuses} model={false} /> : null}
          {part === 'permissions' ? <PermissionsSection config={config} changeConfig={changeConfig} /> : null}
          {part === 'folders' ? <FoldersSection config={config} changeConfig={changeConfig} /> : null}
          {part === 'apps' ? <AppsSection status={mcpStatus} onStatus={setMcpStatus} /> : null}
        </div>
      </SectionTitles>
    );
  }

  return (
    <div className="flex max-w-190 flex-col gap-6">
      <ChatSection {...chat} onStatuses={acceptStatuses} model />
      <Separator />
      <InstructionsSection config={config} changeConfig={changeConfig} />
      <Separator />
      <PermissionsSection config={config} changeConfig={changeConfig} />
      <Separator />
      <FoldersSection config={config} changeConfig={changeConfig} />
      <Separator />
      <AppsSection status={mcpStatus} onStatus={setMcpStatus} />
    </div>
  );
}
