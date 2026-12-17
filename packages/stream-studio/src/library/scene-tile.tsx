import { DotsThree } from '@phosphor-icons/react';
import { type ButtonHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Badge, Button, DropdownMenu, Label, PointContextMenu, StatusDot, Tile, usePointContextMenu, type MenuEntry } from '@lumacast/ui';

/** Where a scene is on air: the Preview monitor, the Program monitor, or both. */
export type SceneTileStatus = 'preview' | 'program';

/** PREVIEW is green, PROGRAM is red. */
export function SceneStatusBadge({ status }: { status: SceneTileStatus }) {
  const program = status === 'program';
  return (
    <Badge tone={program ? 'error' : 'success'} variant="soft" size="sm" shape="pill">
      <StatusDot tone={program ? 'error' : 'success'} />
      {program ? 'PROGRAM' : 'PREVIEW'}
    </Badge>
  );
}

export interface SceneTileProps {
  name: string;
  /** The picture: a `SceneThumbnail`. */
  thumbnail: ReactNode;
  statuses: readonly SceneTileStatus[];
  selected: boolean;
  /** The ··· menu and the right-click menu. */
  menuEntries: MenuEntry[];
  /** Replaces the name while it is being renamed. */
  nameSlot?: ReactNode;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  onActivate?: () => void;
  /** Extra props for the clickable surface, e.g. a sortable list's drag handle. */
  surfaceProps?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'onClick' | 'onDoubleClick' | 'onContextMenu'>;
  surfaceRef?: Ref<HTMLButtonElement>;
}

/** A scene as a row: picture, name, where it is on air, and its menu. Used by the playlist's scene list. */
export function SceneTile({ name, thumbnail, statuses, selected, menuEntries, nameSlot, onSelect, onActivate, surfaceProps, surfaceRef }: SceneTileProps) {
  const menu = usePointContextMenu();
  return (
    <>
      <Tile
        {...surfaceProps}
        ref={surfaceRef}
        orientation="horizontal"
        selected={selected}
        aria-label={name}
        onClick={onSelect}
        onDoubleClick={onActivate}
        onContextMenu={(event) => menu.show(event)}
      >
        <Tile.Media aspect="16 / 9" className="pointer-events-none grid place-items-center [&>*]:size-full">{thumbnail}</Tile.Media>
        <Tile.Caption className="flex-col items-start justify-center gap-1 pr-8">
          {nameSlot ?? <Label.xs tone="primary" weight="strong" className="min-w-0 max-w-full truncate" title={name}>{name}</Label.xs>}
          {statuses.length > 0 && <span className="flex min-w-0 flex-wrap items-center gap-1">{statuses.map((status) => <SceneStatusBadge key={status} status={status} />)}</span>}
        </Tile.Caption>
        <Tile.Overlay>
          <DropdownMenu
            align="end"
            entries={menuEntries}
            trigger={<Button.Icon variant="ghost" size="xs" label={`${name} options`}><DotsThree /></Button.Icon>}
          />
        </Tile.Overlay>
      </Tile>
      <PointContextMenu open={menu.open} position={menu.position} entries={menuEntries} label={`${name} options`} onClose={menu.close} />
    </>
  );
}
