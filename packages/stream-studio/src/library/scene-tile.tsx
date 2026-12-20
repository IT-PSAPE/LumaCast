import { type ButtonHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react';
import { cn, Badge, Button, DropdownMenu, PointContextMenu, TextBlock, Tile, usePointContextMenu, type MenuEntry, DotsThree } from '@lumacast/ui';
import { MONITOR_LABELS, MONITOR_TONES, type MonitorKind } from '../shared/monitor-tones';

/** Where a scene is on air: the Preview monitor, the Program monitor, or both. */
export type SceneTileStatus = MonitorKind;

/** The badges that float over a scene's picture, one for each monitor showing it. Renders nothing for an idle scene. */
export function SceneStatusBadges({ statuses }: { statuses: readonly SceneTileStatus[] }) {
  if (statuses.length === 0) return null;
  return (
    <span className="pointer-events-none flex flex-wrap items-start gap-0.5">
      {statuses.map((status) => (
        <Badge key={status} tone={MONITOR_TONES[status]} variant="solid" size="sm" className="shadow-sm">{MONITOR_LABELS[status]}</Badge>
      ))}
    </span>
  );
}

/** The scene's name with where it is on air, for the tile's accessible name. */
export function sceneTileLabel(name: string, statuses: readonly SceneTileStatus[]): string {
  return statuses.length === 0 ? name : `${name}, in ${statuses.map((status) => MONITOR_LABELS[status]).join(' and ')}`;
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
  onRename?: () => void;
  /** Extra props for the clickable surface, e.g. a sortable list's drag handle. */
  surfaceProps?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'onClick' | 'onDoubleClick' | 'onContextMenu'>;
  surfaceRef?: Ref<HTMLButtonElement>;
}

/** A scene as a row: picture with where it is on air, name, and its menu. Used by the playlist's scene list. */
export function SceneTile({ name, thumbnail, statuses, selected, menuEntries, nameSlot, onSelect, onActivate, onRename, surfaceProps, surfaceRef }: SceneTileProps) {
  const menu = usePointContextMenu();
  return (
    <>
      <Tile
        {...surfaceProps}
        ref={surfaceRef}
        orientation="horizontal"
        selected={selected}
        aria-label={sceneTileLabel(name, statuses)}
        onClick={onSelect}
        onDoubleClick={onActivate}
        onContextMenu={(event) => menu.show(event)}
      >
        <Tile.Media width="8rem" className="pointer-events-none">
          <span className="grid size-full place-items-center [&>*]:size-full">{thumbnail}</span>
          <span className="absolute left-1 right-0.5 top-1"><SceneStatusBadges statuses={statuses} /></span>
        </Tile.Media>
        <Tile.Caption className="pr-8">
          <TextBlock
            className={cn('text-label-sm min-w-0 break-words font-semibold leading-[1.4] text-primary',
              nameSlot ? 'max-h-[3lh] flex-1' : 'line-clamp-3')}
            title={nameSlot ? undefined : name}
            // The clicks preceding a rename must never switch the live scene.
            onClick={onRename && ((event) => event.stopPropagation())}
            onDoubleClick={onRename && ((event) => {
              event.preventDefault();
              event.stopPropagation();
              onRename();
            })}
          >
            {nameSlot ?? name}
          </TextBlock>
        </Tile.Caption>
        <Tile.Overlay>
          <DropdownMenu
            align="end"
            entries={menuEntries}
            trigger={<Button.Icon variant="ghost" size="sm" label={`${name} options`}><DotsThree /></Button.Icon>}
          />
        </Tile.Overlay>
      </Tile>
      <PointContextMenu open={menu.open} position={menu.position} entries={menuEntries} label={`${name} options`} onClose={menu.close} />
    </>
  );
}
