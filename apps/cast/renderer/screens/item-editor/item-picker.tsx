import { MagnifyingGlass } from '@phosphor-icons/react';
import { useMemo, useRef, useState } from 'react';
import type { ItemRef } from '@lumacast/composition';
import { ItemIcon } from '../../components/display/entity-icon';
import { Button, Popover, TextField, CaretDown } from '@lumacast/ui';
import { useItemEditorScreen } from './screen-context';
import { ItemPickerOption } from './item-picker-option';

// Combobox-style picker that replaces the static item title in the edit
// screen's left panel. Click the trigger to open a popover with a search
// input and a filtered list of items; pick one to switch.
export function ItemPicker() {
  const { state, actions } = useItemEditorScreen();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return state.pickerItems;
    return state.pickerItems.filter((item) => item.title.toLowerCase().includes(q));
  }, [filter, state.pickerItems]);

  const listboxId = 'item-editor-item-picker-listbox';
  const activeOptionId = filtered[highlightedIndex] ? `item-editor-item-option-${filtered[highlightedIndex].itemRef.id}` : undefined;

  function handleOpen() {
    setOpen(true);
    setFilter('');
    setHighlightedIndex(0);
    // Focus the search input on next paint, after the popover mounts.
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function handleClose() {
    setOpen(false);
  }

  function handleSelect(itemRef: ItemRef) {
    actions.browseItem(itemRef);
    handleClose();
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) => Math.min(prev + 1, Math.max(0, filtered.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = filtered[highlightedIndex];
      if (target) handleSelect(target.itemRef);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      handleClose();
    }
  }

  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="md"
        onClick={open ? handleClose : handleOpen}
        aria-label="Select item"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        className="min-w-0 flex-1 justify-start"
        title={state.currentItem?.title ?? 'No item selected'}
      >
        {state.currentItemRef ? <ItemIcon entity={state.currentItemRef} className="shrink-0 text-tertiary" /> : null}
        <span className="min-w-0 flex-1 truncate text-left">
          {state.currentItem?.title ?? 'No item selected'}
        </span>
        <CaretDown className="size-icon-md shrink-0 text-tertiary" />
      </Button>
      <Popover.Root anchor={triggerRef.current} open={open} onOpenChange={(nextOpen) => { if (nextOpen) handleOpen(); else handleClose(); }}>
        <Popover.Content placement="bottom-start" offset={4} axisLock className="w-72 max-w-none overflow-hidden p-0">
        <div className="flex w-full flex-col">
          <div className="p-1">
            <TextField
              ref={inputRef}
              size="sm"
              aria-label="Search items"
              value={filter}
              onValueChange={(next) => { setFilter(next); setHighlightedIndex(0); }}
              onKeyDown={handleInputKeyDown}
              placeholder="Search items"
              inputProps={{
                role: 'combobox',
                'aria-expanded': open,
                'aria-controls': listboxId,
                'aria-activedescendant': activeOptionId,
                'aria-autocomplete': 'list',
                'data-shortcuts-scope': 'ignore',
              }}
            >
              <span className="order-first flex shrink-0 items-center text-tertiary"><MagnifyingGlass className="size-icon-md" /></span>
            </TextField>
          </div>
          <div ref={listRef} id={listboxId} role="listbox" aria-label="Items" className="max-h-72 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="px-2 py-1.5 text-body-sm text-tertiary">No items match.</div>
            ) : (
              filtered.map((item, index) => (
                <ItemPickerOption
                  key={item.itemRef.id}
                  item={item}
                  isCurrent={state.currentItemRef !== null && state.currentItemRef.type === item.itemRef.type && state.currentItemRef.id === item.itemRef.id}
                  isHighlighted={index === highlightedIndex}
                  onSelect={handleSelect}
                  onHighlight={() => setHighlightedIndex(index)}
                />
              ))
            )}
          </div>
        </div>
        </Popover.Content>
      </Popover.Root>
    </>
  );
}
