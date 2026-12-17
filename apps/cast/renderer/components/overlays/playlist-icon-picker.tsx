import { Button, Popover, Tooltip, type PopoverAnchor } from '@lumacast/ui';
import { PLAYLIST_ICONS } from '../display/playlist-icon';

const COLUMNS = 8;
const DEFAULT_ICON_ID = PLAYLIST_ICONS[0]!.id;

interface PlaylistIconPickerProps {
  open: boolean;
  /** The row's icon, which the popover points at. */
  anchor: PopoverAnchor | null;
  /** The playlist's stored icon; null shows the default as current. */
  icon: string | null | undefined;
  /** Called with the chosen icon name, or null for the default. The picker closes after choosing. */
  onSelect: (icon: string | null) => void;
  onOpenChange: (open: boolean) => void;
}

const ARROW_OFFSETS: Record<string, (index: number) => number> = {
  ArrowLeft: (index) => index - 1,
  ArrowRight: (index) => index + 1,
  ArrowUp: (index) => index - COLUMNS,
  ArrowDown: (index) => index + COLUMNS,
};

// As the grid mounts, before the menu that opened it closes: a menu hands focus back only while it still holds it.
function focusCurrentIcon(grid: HTMLDivElement | null) {
  grid?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
}

/** Icon choices for one playlist: a grid of icon buttons that saves the choice and closes. */
export function PlaylistIconPicker({ open, anchor, icon, onSelect, onOpenChange }: PlaylistIconPickerProps) {
  const currentId = icon && PLAYLIST_ICONS.some((option) => option.id === icon) ? icon : DEFAULT_ICON_ID;

  function choose(id: string) {
    onSelect(id === DEFAULT_ICON_ID ? null : id);
    onOpenChange(false);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const move = ARROW_OFFSETS[event.key];
    if (!move) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const target = buttons[move(index)];
    if (index === -1 || !target) return;
    event.preventDefault();
    target.focus();
  }

  return (
    <Popover.Root open={open} anchor={anchor} onOpenChange={onOpenChange}>
      <Popover.Content placement="bottom-start" offset={8} className="w-fit p-2">
        <div
          ref={focusCurrentIcon}
          role="toolbar"
          aria-label="Playlist icon"
          data-shortcuts-scope="ignore"
          className="grid gap-0.5"
          style={{ gridTemplateColumns: `repeat(${COLUMNS}, max-content)` }}
          onKeyDown={handleKeyDown}
        >
          {PLAYLIST_ICONS.map(({ id, label, Icon }) => (
            <Tooltip key={id} content={label}>
              <Button.Icon
                variant="ghost"
                label={label}
                pressed={id === currentId}
                onClick={() => choose(id)}
              >
                <Icon />
              </Button.Icon>
            </Tooltip>
          ))}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}
