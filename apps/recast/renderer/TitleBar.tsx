import { ApplicationMenuButton, Button, Tooltip, WindowChrome } from '@lumacast/ui';
import { Info } from '@phosphor-icons/react';
import type { RecastApi } from '../shared/api';

export function TitleBar({ platform, archive, busy, reading, onMenu, onOpen, onArchive, onFormats }: {
  platform: RecastApi['platform']; archive: boolean; busy: boolean; reading: boolean; onMenu: (x: number, y: number) => Promise<void>; onOpen: () => void; onArchive: () => void; onFormats: () => void;
}) {
  return <WindowChrome platform={platform}>
    {platform === 'darwin' ? null : <WindowChrome.Start draggable><ApplicationMenuButton onOpen={onMenu} /><WindowChrome.Title>Recast</WindowChrome.Title></WindowChrome.Start>}
    <WindowChrome.Center />
    <WindowChrome.End>
      <Button size="md" disabled={busy || reading} onClick={onOpen}>Open</Button>
      <Button size="md" disabled={busy} pressed={archive} onClick={onArchive}>Archive</Button>
      <Tooltip content="Supported Formats" side="bottom" align="end"><Button.Icon size="md" variant="ghost" label="Supported Formats" onClick={onFormats}>
        <Info aria-hidden="true" />
      </Button.Icon></Tooltip>
    </WindowChrome.End>
  </WindowChrome>;
}
