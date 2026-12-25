import type { Shoot } from '@lumacast/photo-model';
import {
  Button,
  cn,
  DropdownMenu,
  InlineRenameInput,
  Label,
  ListRow,
  Panel,
  Plus,
  PointContextMenu,
  ScrollArea,
  useConfirm,
  usePointContextMenu,
} from '@lumacast/ui';
import { useState } from 'react';
import { plural } from '../../shared/text';
import { keys } from '../shortcuts';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { shootCounts } from '../state/view';

export function ShootsPanel() {
  const store = useStore();
  const session = useSession();
  const confirm = useConfirm();
  const menu = usePointContextMenu();
  const shoots = useFlux((state) => state.shoots);
  const open = useFlux((state) => state.shoot);
  const counts = useFlux(shootCounts);
  const importing = useFlux((state) => state.importing);
  const [target, setTarget] = useState<Shoot | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const missing = target ? (counts.get(target.id)?.missing ?? 0) : 0;
  const here = target ? (counts.get(target.id)?.here ?? 0) : 0;

  function exportPicks(shoot: Shoot) {
    session.openShoot(shoot.id);
    store.set({ dialog: 'export', selected: store.get().active ? [store.get().active!] : [] });
  }
  async function remove(shoot: Shoot) {
    const yes = await confirm({
      title: `Remove “${shoot.name}”?`,
      description: 'The photo files stay where they are.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (yes) await session.removeShoot(shoot.id);
  }
  const lost = () => [...store.get().photos.values()].filter((photo) => photo.shootId === target?.id && photo.missing).map(({ id }) => id);

  return (
    <Panel aria-label="Shoots">
      <Panel.Header>
        <Panel.HeaderContent>
          <Label.sm tone="primary">Shoots</Label.sm>
        </Panel.HeaderContent>
        <Panel.HeaderActions>
          <DropdownMenu
            align="end"
            label="Import"
            disabled={importing}
            trigger={
              <Button.Icon label="Import" title="Import">
                <Plus />
              </Button.Icon>
            }
            entries={[
              { id: 'photos', label: 'Photos…', shortcut: keys('mod+I'), onSelect: () => void session.chooseImport(false) },
              { id: 'folder', label: 'Folder…', shortcut: keys('mod+shift+I'), onSelect: () => void session.chooseImport(true) },
            ]}
          />
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body>
        <ScrollArea className="h-full">
          <div className="p-1">
            {[...shoots]
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .map((shoot) => {
                const count = counts.get(shoot.id) ?? { here: 0, missing: 0 };
                const gone = count.here === 0 && count.missing > 0;
                return (
                  <div key={shoot.id} data-shoot={shoot.id} className="rounded-control data-over:ring-2 data-over:ring-brand">
                    <ListRow
                      selected={shoot.id === open}
                      title={gone ? `${plural(count.missing)} missing` : shoot.name}
                      className={cn(gone && 'opacity-50')}
                      onClick={() => {
                        if (shoot.id !== open) session.openShoot(shoot.id);
                      }}
                      surfaceProps={{
                        onContextMenu: (event) => {
                          setTarget(shoot);
                          menu.show(event);
                        },
                        onDoubleClick: () => setRenaming(shoot.id),
                      }}
                    >
                      <ListRow.Content>
                        <Label.sm className="truncate">
                          {renaming === shoot.id ? (
                            <InlineRenameInput
                              value={shoot.name}
                              label="Shoot name"
                              maxLength={120}
                              onCancel={() => setRenaming(null)}
                              onCommit={(name) => {
                                setRenaming(null);
                                if (name && name !== shoot.name) session.renameShoot(shoot.id, name);
                              }}
                            />
                          ) : (
                            shoot.name
                          )}
                        </Label.sm>
                      </ListRow.Content>
                      <ListRow.Trailing className="text-label-sm tabular-nums">{count.here}</ListRow.Trailing>
                    </ListRow>
                  </div>
                );
              })}
          </div>
        </ScrollArea>
      </Panel.Body>
      <PointContextMenu
        open={menu.open}
        position={menu.position}
        onClose={menu.close}
        label="Shoot"
        entries={
          target
            ? [
                { id: 'rename', label: 'Rename', onSelect: () => setRenaming(target.id) },
                { id: 'export', label: 'Export picks…', disabled: !here, onSelect: () => exportPicks(target) },
                { separator: true },
                ...(missing
                  ? [
                      {
                        id: 'missing',
                        label: `Remove ${missing} missing ${missing === 1 ? 'photo' : 'photos'}`,
                        onSelect: () => void session.remove(lost()),
                      },
                    ]
                  : []),
                { id: 'remove', label: 'Remove shoot', danger: true, onSelect: () => void remove(target) },
              ]
            : []
        }
      />
    </Panel>
  );
}
