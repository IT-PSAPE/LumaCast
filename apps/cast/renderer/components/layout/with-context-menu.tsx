import { memo, type ComponentType } from 'react';
import { ContextMenu } from '@lumacast/ui';

interface WithContextMenuOptions<P> {
  /** Keeps the wrapper in React.memo, so a row re-renders only when its own props change. */
  memo?: boolean;
  /** Renders the body without a menu root, e.g. the copy of a row that follows the pointer while dragging. */
  bypass?: (props: P) => boolean;
}

/**
 * Puts a row or card body under its own `ContextMenu.Root`. The body calls
 * `useContextMenuTrigger`, which needs the root above it, so the root cannot live in the body.
 */
export function withContextMenu<P extends object>(Body: ComponentType<P>, name: string, options: WithContextMenuOptions<P> = {}) {
  function WithContextMenu(props: P) {
    if (options.bypass?.(props)) return <Body {...props} />;
    return (
      <ContextMenu.Root>
        <Body {...props} />
      </ContextMenu.Root>
    );
  }
  WithContextMenu.displayName = options.memo ? `${name}Impl` : name;
  return (options.memo ? memo(WithContextMenu) : WithContextMenu) as ComponentType<P>;
}
