import type { AgentConfig } from '@lumacast/protocol';
import { Body, Button, DotsThree, DropdownMenu } from '@lumacast/ui';
import { Folder } from '@phosphor-icons/react';
import { castApi } from '@renderer/runtime/cast-gateway';
import { ErrorLine, SettingRow, SettingSection } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

/** Shortens the home folder to `~`, as Finder and Terminal people know it. */
function displayPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

// The assistant only ever reads from these folders (`PathAuthorizer` in main), so the page says "open", never "save".
export function FoldersSection({ config, changeConfig }: { config: AgentConfig; changeConfig: ChangeConfig }) {
  const { error, run } = useTask();
  return (
    <SettingSection title="Folders" description="Where the assistant can open files.">
      {config.filesystem.allowedRoots.length > 0 ? (
        <div className="flex flex-col">
          {config.filesystem.allowedRoots.map((path) => (
            <SettingRow
              key={path}
              leading={<Folder aria-hidden="true" className="size-icon-lg shrink-0 text-primary" />}
              title={<span title={path} className="wrap-anywhere">{displayPath(path)}</span>}
              support={<Body.sm tone="secondary">Open only</Body.sm>}
            >
              <DropdownMenu align="end" trigger={<Button.Icon size="sm" label={`More for ${displayPath(path)}`}><DotsThree /></Button.Icon>}>
                <DropdownMenu.Item label="Remove" onSelect={() => void run(() => changeConfig(() => castApi.agentRevokeFilesystemRoot({ path })))} />
              </DropdownMenu>
            </SettingRow>
          ))}
        </div>
      ) : null}
      <ErrorLine>{error}</ErrorLine>
      <Button size="md" className="self-start" onClick={() => void run(() => changeConfig(() => castApi.agentGrantFilesystemRoot()))}>Add Folder…</Button>
    </SettingSection>
  );
}
