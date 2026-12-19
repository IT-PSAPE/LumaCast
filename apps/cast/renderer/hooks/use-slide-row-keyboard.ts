import { useCallback, type KeyboardEventHandler } from 'react';
import { focusShowSlideBrowser } from '../utils/keyboard-shortcut-target';

/** Select a focused slide without taking it live. Space remains the drag key. */
export function useSlideRowKeyboard({ onSelect, dragKeyDown, onKeyDown }: {
  onSelect: (toggle: boolean) => void;
  dragKeyDown?: KeyboardEventHandler<HTMLElement>;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}): KeyboardEventHandler<HTMLElement> {
  return useCallback((event) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.target !== event.currentTarget
      || (event.key !== 'Enter' && event.key !== ' ')) return;
    if (event.repeat || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey
      || (event.shiftKey && event.key !== ' ')) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' || event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      onSelect(event.shiftKey);
      if (!event.shiftKey) focusShowSlideBrowser(event.currentTarget);
      return;
    }
    dragKeyDown?.(event);
    // A generated slide can be selected, but it has no drag activator.
    event.preventDefault();
  }, [dragKeyDown, onKeyDown, onSelect]);
}
