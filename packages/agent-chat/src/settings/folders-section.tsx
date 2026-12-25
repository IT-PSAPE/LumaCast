import type { AgentConfig } from '@lumacast/agent-model';
import { Body, Button, DotsThree, DropdownMenu } from '@lumacast/ui';
import { Folder } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { useAgentApp } from '../app';
import { ErrorLine, SettingRow, SettingSection } from './setting-parts';
import { takeAskedPart } from './settings-part';
import { useTask, type ChangeConfig } from './use-assistant-settings';

/** Shortens the home folder to `~`, as Finder and Terminal people know it. */
function displayPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

export function FoldersSection({ config, changeConfig }: { config: AgentConfig; changeConfig: ChangeConfig }) {
  const { bridge, copy } = useAgentApp();
  const { error, run } = useTask();
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!takeAskedPart('folders')) return;
    add.current?.focus({ preventScroll: true });
    add.current?.closest('section')?.scrollIntoView?.({ block: 'start' });
  }, []);
  return (
    <SettingSection title="Folders" description={copy.folders}>
      {config.filesystem.allowedRoots.length > 0 ? (
        <div className="flex flex-col">
          {config.filesystem.allowedRoots.map((path) => (
            <SettingRow
              key={path}
              leading={<Folder aria-hidden="true" className="size-icon-lg shrink-0 text-primary" />}
              title={<span title={path} className="wrap-anywhere">{displayPath(path)}</span>}
              support={<Body.sm tone="secondary">{copy.folderUse}</Body.sm>}
            >
              <DropdownMenu align="end" trigger={<Button.Icon size="sm" label={`More for ${displayPath(path)}`}><DotsThree /></Button.Icon>}>
                <DropdownMenu.Item label="Remove" onSelect={() => void run(() => changeConfig(() => bridge.agentRevokeFilesystemRoot({ path })))} />
              </DropdownMenu>
            </SettingRow>
          ))}
        </div>
      ) : null}
      <ErrorLine>{error}</ErrorLine>
      <Button ref={add} size="md" className="self-start" onClick={() => void run(() => changeConfig(() => bridge.agentGrantFilesystemRoot()))}>Add Folder…</Button>
    </SettingSection>
  );
}
