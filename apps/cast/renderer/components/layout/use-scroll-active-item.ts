import { useEffect, useRef } from 'react';

/**
 * Returns a ref that, when attached to an element, scrolls that element into
 * view inside its nearest scroll container whenever `isActive` becomes true.
 * The breathing room comes from the container's CSS `scroll-padding`
 * (e.g. `viewportClassName="scroll-p-2"` on the ui `ScrollArea`).
 */
export function useScrollAreaActiveItem<T extends HTMLElement = HTMLDivElement>(isActive: boolean) {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    if (!isActive) return;
    ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [isActive]);

  return ref;
}
