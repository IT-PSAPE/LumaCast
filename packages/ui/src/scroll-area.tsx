import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from 'react';
import { CSPProvider } from '@base-ui/react/csp-provider';
import { ScrollArea as BaseScrollArea } from '@base-ui/react/scroll-area';
import { cn } from './cn';

// Built on Base UI's ScrollArea: it hides the native scrollbar and renders
// token-styled overlay bars driven by the viewport's real scroll position, so
// wheel, touch, keyboard and find-in-page behave natively.

export type ScrollAreaOrientation = 'vertical' | 'horizontal' | 'both';

export interface ScrollAreaProps {
  /** Which axes get a scrollbar. Defaults to `vertical`. */
  orientation?: ScrollAreaOrientation;
  /** Names the scrollable region (renders `role="region"`). Provide it when the content is not self-evidently labelled. */
  'aria-label'?: string;
  /** Root (outer box) classes: give it the size, e.g. `h-64`. */
  className?: string;
  /** Classes for the scrolling viewport. */
  viewportClassName?: string;
  /** Viewport ref, for scroll-position control (virtualisation, scroll-into-view). */
  viewportRef?: Ref<HTMLDivElement>;
  /** Overrides the viewport role (e.g. `list`). Defaults to `region` when `aria-label` is set. */
  viewportRole?: string;
  /** Key handling on the viewport (it is focusable, so arrow-key scrolling and custom shortcuts land here). */
  onViewportKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** Extra attributes for the viewport: `data-*`, `aria-*`, `tabIndex`. `className`, `role` and `ref` have dedicated props. */
  viewportProps?: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'role' | 'onKeyDown' | 'children'> & { [attr: `data-${string}`]: string | number | boolean | undefined };
  children: ReactNode;
}

const barClasses = 'flex touch-none select-none p-0.5 opacity-0 transition-opacity data-[hovering]:opacity-100 data-[scrolling]:opacity-100 data-[orientation=vertical]:w-scrollbar data-[orientation=horizontal]:h-scrollbar data-[orientation=horizontal]:flex-col motion-reduce:transition-none forced-colors:opacity-100';
const thumbClasses = 'flex-1 rounded-hairline bg-tertiary hover:bg-secondary data-[orientation=vertical]:w-full data-[orientation=horizontal]:h-full forced-colors:bg-[ButtonText]';

export function ScrollArea({
  orientation = 'vertical',
  'aria-label': ariaLabel,
  className,
  viewportClassName,
  viewportRef,
  viewportRole,
  onViewportKeyDown,
  viewportProps,
  children,
}: ScrollAreaProps) {
  const vertical = orientation !== 'horizontal';
  const horizontal = orientation !== 'vertical';
  const area = (
    <BaseScrollArea.Root className={cn('relative min-h-0 min-w-0 overflow-hidden', className)}>
      <BaseScrollArea.Viewport
        {...viewportProps}
        data-scroll-viewport=""
        ref={viewportRef}
        role={viewportRole ?? (ariaLabel ? 'region' : undefined)}
        aria-label={ariaLabel}
        onKeyDown={onViewportKeyDown}
        className={cn('size-full overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring', viewportClassName)}
      >
        {/* Base UI grows the content to fit; without a horizontal bar it must wrap to the viewport instead. */}
        <BaseScrollArea.Content style={horizontal ? undefined : { minWidth: 0 }}>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      {vertical ? (
        <BaseScrollArea.Scrollbar orientation="vertical" className={cn(barClasses, 'absolute inset-y-0 right-0')}>
          <BaseScrollArea.Thumb className={thumbClasses} />
        </BaseScrollArea.Scrollbar>
      ) : null}
      {horizontal ? (
        <BaseScrollArea.Scrollbar orientation="horizontal" className={cn(barClasses, 'absolute inset-x-0 bottom-0')}>
          <BaseScrollArea.Thumb className={thumbClasses} />
        </BaseScrollArea.Scrollbar>
      ) : null}
    </BaseScrollArea.Root>
  );
  return <CSPProvider disableStyleElements>{area}</CSPProvider>;
}
