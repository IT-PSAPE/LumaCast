import { Body, Button, Separator } from '@lumacast/ui';
import { AppsSection } from './assistant/apps-section';
import { ChatSection } from './assistant/chat-section';
import { FoldersSection } from './assistant/folders-section';
import { InstructionsSection } from './assistant/instructions-section';
import { PermissionsSection } from './assistant/permissions-section';
import { useAssistantSettings } from './assistant/use-assistant-settings';

/** Settings › Assistant. */
export function AgentSettingsPanel() {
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

  return (
    <div className="flex max-w-190 flex-col gap-6">
      <ChatSection config={config} statuses={statuses} changeConfig={changeConfig} onStatuses={acceptStatuses} />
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
