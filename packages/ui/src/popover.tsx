import { createContext, useCallback, useContext, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { cn } from './cn';
import { OVERLAY_SURFACE_CLASSES, useOverlayContainer, useOverlayStackEntry } from './overlay';

type PopoverSide = 'top' | 'bottom' | 'left' | 'right';
type PopoverAlign = 'start' | 'center' | 'end';

export type PopoverPlacement =
  | 'top' | 'top-start' | 'top-end'
  | 'bottom' | 'bottom-start' | 'bottom-end'
  | 'left' | 'left-start' | 'left-end'
  | 'right' | 'right-start' | 'right-end';

/** An external element or virtual rectangle for popovers opened from canvas/pointer state. */
export type PopoverAnchor = HTMLElement | { getBoundingClientRect: () => DOMRect };

export interface PopoverRootProps {
  children: ReactNode;
  /** Optional external anchor for virtual/canvas interactions that have no trigger element. */
  anchor?: PopoverAnchor | null;
  /** Controlled open state; omit to let Root manage it. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface PopoverContentProps {
  children: ReactNode;
  placement?: PopoverPlacement;
  offset?: number;
  className?: string;
  /** Restricts collision fallback to the main axis (e.g. bottom may flip to top). */
  axisLock?: boolean;
}

interface PopoverContextValue {
  open: boolean;
  anchor?: PopoverAnchor | null;
  zIndex: number;
  container: HTMLElement | undefined;
}

const PopoverContext = createContext<PopoverContextValue | null>(null);
const VIEWPORT_PADDING = 8;

function usePopoverContext() {
  const value = useContext(PopoverContext);
  if (!value) throw new Error('Popover.Trigger and Popover.Content must be used within Popover.Root');
  return value;
}

function parsePlacement(placement: PopoverPlacement): { side: PopoverSide; align: PopoverAlign } {
  const idx = placement.indexOf('-');
  if (idx === -1) return { side: placement as PopoverSide, align: 'center' };
  return { side: placement.slice(0, idx) as PopoverSide, align: placement.slice(idx + 1) as PopoverAlign };
}

function Root({ children, anchor, open, defaultOpen = false, onOpenChange }: PopoverRootProps) {
  const isControlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const resolvedOpen = isControlled ? open : uncontrolledOpen;
  const { zIndex, isTopmost } = useOverlayStackEntry(resolvedOpen);
  const container = useOverlayContainer();

  const handleOpenChange = useCallback((nextOpen: boolean, details: BasePopover.Root.ChangeEventDetails) => {
    if (!nextOpen && details.reason === 'outside-press') {
      const target = details.event.target;
      // A dialog opened from this popover (a confirmation) sits above it; answering it is not a press outside.
      if (!isTopmost && target instanceof Element && target.closest('.modal,.modal-backdrop')) return details.cancel();
      // An external anchor commonly toggles its own popover; don't make that
      // click close and then immediately reopen it. Keep nested popup actions
      // alive while their item click is delivered.
      if (target instanceof Node && anchor instanceof HTMLElement && anchor.contains(target)) return details.cancel();
      if (target instanceof Element && target.closest('[data-popover-content="true"],[data-context-menu-owned="true"]')) return details.cancel();
    }
    if (!isControlled) setUncontrolledOpen(nextOpen);
    onOpenChange?.(nextOpen);
  }, [anchor, isControlled, isTopmost, onOpenChange]);

  const value = useMemo(() => ({ open: resolvedOpen, anchor, zIndex, container }), [anchor, container, resolvedOpen, zIndex]);

  return (
    <PopoverContext.Provider value={value}>
      <BasePopover.Root open={resolvedOpen} onOpenChange={handleOpenChange}>
        {children}
      </BasePopover.Root>
    </PopoverContext.Provider>
  );
}

function Trigger(props: ComponentProps<typeof BasePopover.Trigger>) {
  return <BasePopover.Trigger {...props} />;
}

function Content({ children, placement = 'bottom', offset = 4, className, axisLock = false }: PopoverContentProps) {
  const { anchor, zIndex, container } = usePopoverContext();
  const { side, align } = parsePlacement(placement);

  return (
    <BasePopover.Portal container={container}>
      <BasePopover.Positioner
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={offset}
        positionMethod="fixed"
        collisionPadding={VIEWPORT_PADDING}
        collisionAvoidance={axisLock ? { side: 'flip', align: 'flip', fallbackAxisSide: 'none' } : undefined}
        className="pointer-events-none"
        style={{ zIndex }}
      >
        <BasePopover.Popup
        // Callers own their popup's keyboard focus (for example a picker keeps
        // focus in its search input), so opening the surface doesn't move it.
        initialFocus={false}
        data-popover-content="true"
        className={cn(OVERLAY_SURFACE_CLASSES, 'pointer-events-auto p-3 outline-hidden', className)}
        render={(props, state) => (
          <div {...props} data-popover-placement={state.align === 'center' ? state.side : `${state.side}-${state.align}`} />
        )}
      >
        {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

/** Non-modal floating surface. Compose `Root`, an optional `Trigger`, and `Content`. */
export const Popover = Object.assign(Root, { Root, Trigger, Content, Title: BasePopover.Title });
