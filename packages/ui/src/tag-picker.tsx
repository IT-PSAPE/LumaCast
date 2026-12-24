import { Combobox } from '@base-ui/react/combobox';
import { useState, type ReactNode } from 'react';
import { cn } from './cn';
import { X } from './icons';
import { OVERLAY_SURFACE_CLASSES, useOverlayContainer, useOverlayStackEntry } from './overlay';
import { tagVariants } from './tag';

export interface TagPickerProps<T> {
  /** What was picked, each shown as a tag that can be removed. */
  value: readonly T[];
  onValueChange: (value: readonly T[]) => void;
  /** Everything there is to pick from. */
  items: readonly T[];
  itemKey: (item: T) => string;
  /** The text on a tag. */
  itemLabel: (item: T) => string;
  matches: (item: T, query: string) => boolean;
  isItemDisabled?: (item: T) => boolean;
  /** A suggestion's row. Defaults to its label. */
  renderItem?: (item: T) => ReactNode;
  /** Shown when nothing matches what was typed. */
  emptyText: string;
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
  className?: string;
  /** Accessible name of the text input. */
  'aria-label': string;
}

/** Picks from a known list: suggests while typing and turns each pick into a tag. `TagInput` takes free text instead. */
export function TagPicker<T>({
  value, onValueChange, items, itemKey, itemLabel, matches, isItemDisabled, renderItem = itemLabel, emptyText, placeholder, disabled = false, maxLength,
  className, 'aria-label': ariaLabel,
}: TagPickerProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { zIndex } = useOverlayStackEntry(open);
  const container = useOverlayContainer();
  const picked = new Set(value.map(itemKey));
  const text = query.trim();
  const suggestions = items.filter((item) => !picked.has(itemKey(item)) && (text === '' || matches(item, text)));

  return (
    <Combobox.Root<T, true>
      multiple
      items={suggestions}
      filter={null}
      value={[...value]}
      onValueChange={(next, details) => {
        // Escape is for closing what is open, not for throwing the tags away.
        if (details.reason === 'escape-key') { details.allowPropagation(); return; }
        onValueChange(next);
      }}
      isItemEqualToValue={(item, other) => itemKey(item) === itemKey(other)}
      itemToStringLabel={itemLabel}
      inputValue={query}
      onInputValueChange={setQuery}
      open={open}
      // Nothing to show until something is typed, unless the arrow keys ask for the list.
      onOpenChange={setOpen}
      openOnInputClick={false}
      autoHighlight
      disabled={disabled}
    >
      <Combobox.InputGroup
        className={cn(
          'flex min-h-control-md min-w-0 flex-wrap items-center gap-1 rounded-control bg-tertiary p-1 text-label-sm text-primary transition-colors focus-within:ring-1 focus-within:ring-focus-ring',
          disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-brand-subtle',
          className,
        )}
      >
        <Combobox.Chips className="contents">
          {value.map((item) => (
            <Combobox.Chip
              key={itemKey(item)}
              aria-label={itemLabel(item)}
              className={tagVariants({ removable: true, className: 'outline-none focus:ring-1 focus:ring-focus-ring' })}
            >
              <span className="truncate" title={itemLabel(item)}>{itemLabel(item)}</span>
              <Combobox.ChipRemove aria-label={`Remove ${itemLabel(item)}`} className="grid size-icon-sm shrink-0 cursor-pointer place-items-center text-tertiary hover:text-primary">
                <X aria-hidden="true" className="size-2.5" />
              </Combobox.ChipRemove>
            </Combobox.Chip>
          ))}
          <Combobox.Input
            aria-label={ariaLabel}
            placeholder={value.length === 0 ? placeholder : undefined}
            maxLength={maxLength}
            autoComplete="off"
            spellCheck={false}
            className="h-5 min-w-16 flex-1 bg-transparent px-2 text-primary placeholder:text-tertiary focus:outline-none disabled:cursor-not-allowed"
          />
        </Combobox.Chips>
      </Combobox.InputGroup>
      <Combobox.Portal container={container}>
        <Combobox.Positioner align="start" sideOffset={4} positionMethod="fixed" className="pointer-events-none outline-none" style={{ zIndex }}>
          <Combobox.Popup data-popover-content="true" className={cn(OVERLAY_SURFACE_CLASSES, 'w-60')}>
            <Combobox.Empty className="px-2 py-1.5 text-body-sm text-tertiary empty:hidden">{emptyText}</Combobox.Empty>
            <Combobox.List>
              {(item: T) => (
                <Combobox.Item
                  key={itemKey(item)}
                  value={item}
                  disabled={isItemDisabled?.(item)}
                  className="cursor-pointer rounded-control px-2 py-1.5 text-label-sm text-primary outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-highlighted:bg-surface-hover"
                >
                  {renderItem(item)}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
