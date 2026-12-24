import { Button, ScrollArea, X } from '@lumacast/ui';
import { WarningCircle } from '@phosphor-icons/react';
import type { RecastApi } from '../shared/api';
import { fileSize } from './messages';
import type { Item } from './store';
import { Thumbnail } from './Thumbnail';

export function ArchiveList({ api, items, locked, onRemove }: { api: RecastApi; items: readonly Item[]; locked: boolean; onRemove: (id: string) => void }) {
  return <ScrollArea className="min-h-0 flex-1">
    <ul aria-label="Files to archive" className="mx-auto flex w-full max-w-198 flex-col gap-4 px-4 py-5">
      {items.map(({ file, version, failed, opening }) => <li key={file.id} className="flex h-12 items-center gap-4">
        <Thumbnail api={api} file={file} version={version} className="h-12 w-18 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-label-md" title={file.name}>{file.name}</span>
        {failed || file.problem?.code === 'moved' ? <WarningCircle weight="fill" aria-label="Moved or not saved" role="img" className="size-4 shrink-0 text-warning" /> : null}
        <span className="shrink-0 text-body-md tabular-nums text-tertiary">{fileSize(file.bytes)}</span>
        <Button.Icon variant="ghost" size="md" label={`Remove ${file.name}`} disabled={locked || opening} onClick={() => onRemove(file.id)}><X aria-hidden="true" /></Button.Icon>
      </li>)}
    </ul>
  </ScrollArea>;
}
