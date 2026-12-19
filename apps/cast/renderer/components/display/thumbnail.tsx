import { Children, isValidElement, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type MouseEventHandler, type ReactElement, type ReactNode, type Ref } from 'react';
import { cn, cv } from '@lumacast/ui';

const thumbnailStyles = cv({
  base: 'group relative w-full min-w-0 overflow-hidden rounded-hairline border bg-primary text-left transition-colors',
  variants: {
    selected: {
      true: ['border-brand bg-brand-soft'],
      false: ['border-primary hover:border-secondary'],
    },
    variant: {
      slide: ['ring-1 ring-transparent transition-[color,background-color,border-color,box-shadow]'],
      default: [],
    },
  },
  compoundVariants: [
    {
      variant: 'slide',
      selected: true,
      className: ['border-transparent bg-primary ring-2 ring-brand'],
    },
    {
      variant: 'slide',
      selected: false,
      className: ['border-secondary hover:ring-(--border-color-secondary)'],
    },
  ],
  defaultVariants: {
    selected: false,
    variant: 'default',
  },
});

type ThumbnailOverlayPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'cover';

interface ThumbnailRootProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onDoubleClick'> {
  children: ReactNode;
  onDoubleClick?: MouseEventHandler<HTMLDivElement>;
  selected?: boolean;
  variant?: 'default' | 'slide';
  aspectRatio?: number;
  ref?: Ref<HTMLDivElement>;
}

interface ThumbnailSlotProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

interface ThumbnailOverlayProps extends ThumbnailSlotProps {
  position?: ThumbnailOverlayPosition;
}

interface ThumbnailSlots {
  body: ReactElement<ThumbnailSlotProps> | null;
  caption: ReactElement<ThumbnailSlotProps> | null;
  overlays: ReactElement<ThumbnailOverlayProps>[];
  preview: ReactElement<ThumbnailSlotProps> | null;
}

function Preview(_props: ThumbnailSlotProps) {
  return null;
}

function Body(_props: ThumbnailSlotProps) {
  return null;
}

function Caption(_props: ThumbnailSlotProps) {
  return null;
}

function Overlay(_props: ThumbnailOverlayProps) {
  return null;
}

/**
 * A clickable tile is keyboard-operable: it is focusable, exposes the button
 * role, and Enter or Space activates it (the same handler as a click, so
 * Shift/Ctrl/Cmd range and toggle selection work from the keyboard too). A
 * caller that supplies its own role, tabIndex or key handling (the sortable
 * tiles spread dnd-kit's, whose Space lifts the tile) keeps it: those win,
 * and a key event the caller already handled (`defaultPrevented`) is not
 * activated again. Keys typed inside a nested field never activate the tile.
 */
function activationProps(
  { onClick, role, tabIndex, onKeyDown }: Pick<ThumbnailRootProps, 'onClick' | 'role' | 'tabIndex' | 'onKeyDown'>,
) {
  const activatable = onClick !== undefined;
  return {
    role: role ?? (activatable ? 'button' : undefined),
    tabIndex: tabIndex ?? (activatable ? 0 : undefined),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      if (!activatable || event.defaultPrevented || event.target !== event.currentTarget) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.repeat || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onClick(event as unknown as MouseEvent<HTMLDivElement>);
    },
  };
}

function Row({ children, className, onClick, onDoubleClick, selected = false, variant = 'default', ref, role, tabIndex, onKeyDown, ...rest }: ThumbnailRootProps) {
  const slots = collectThumbnailSlots(children);
  const activation = activationProps({ onClick, role, tabIndex, onKeyDown });

  return (
    <div
      ref={ref}
      {...rest}
      role={activation.role}
      tabIndex={activation.tabIndex}
      onKeyDown={activation.onKeyDown}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cn(thumbnailStyles({ selected, variant }), 'flex focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand', className)}
    >
      <div className={cn('relative min-w-0 max-w-3xs flex-1 overflow-hidden border-r border-primary bg-tertiary', slots.preview?.props.className)}>
        {slots.preview?.props.children ?? null}
      </div>
      <div
        className={cn('grid min-h-21 min-w-0 content-center gap-1 px-2.5 py-2', slots.body?.props.className)}
        style={slots.body?.props.style}
      >
        {slots.body?.props.children ?? null}
      </div>
      {slots.overlays.map(renderOverlay)}
    </div>
  );
}

function Tile({ children, className, onClick, onDoubleClick, selected = false, variant = 'default', aspectRatio, ref, style, role, tabIndex, onKeyDown, ...rest }: ThumbnailRootProps) {
  const slots = collectThumbnailSlots(children);
  const activation = activationProps({ onClick, role, tabIndex, onKeyDown });
  const bodyStyle = aspectRatio
    ? { ...style, '--thumbnail-aspect-ratio': String(aspectRatio) } as CSSProperties
    : style;

  return (
    <div
      ref={ref}
      {...rest}
      role={activation.role}
      tabIndex={activation.tabIndex}
      onKeyDown={activation.onKeyDown}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cn(thumbnailStyles({ selected, variant }), 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand', className)}
    >
      <div
        className={cn(
          'relative min-w-0 overflow-hidden bg-primary',
          aspectRatio ? '[aspect-ratio:var(--thumbnail-aspect-ratio)]' : 'aspect-video',
          slots.body?.props.className,
        )}
        style={bodyStyle}
      >
        {slots.body?.props.children ?? null}
      </div>
      {slots.overlays.map(renderOverlay)}
      {slots.caption ? (
        <div
          className={cn('min-w-0 truncate border-t border-primary bg-tertiary px-2 py-1 text-body-sm text-secondary transition-colors group-hover:text-primary', slots.caption.props.className)}
          style={slots.caption.props.style}
        >
          {slots.caption.props.children}
        </div>
      ) : null}
    </div>
  );
}

function collectThumbnailSlots(children: ReactNode): ThumbnailSlots {
  const slots: ThumbnailSlots = { body: null, caption: null, overlays: [], preview: null };

  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === Preview) {
      slots.preview = child as ReactElement<ThumbnailSlotProps>;
      return;
    }
    if (child.type === Body) {
      slots.body = child as ReactElement<ThumbnailSlotProps>;
      return;
    }
    if (child.type === Caption) {
      slots.caption = child as ReactElement<ThumbnailSlotProps>;
      return;
    }
    if (child.type === Overlay) {
      slots.overlays.push(child as ReactElement<ThumbnailOverlayProps>);
    }
  });

  return slots;
}

function renderOverlay(overlay: ReactElement<ThumbnailOverlayProps>) {
  const position = overlay.props.position ?? 'top-right';
  const positionClassName = getOverlayPositionClassName(position);
  const overlayKey = overlay.key ?? `${position}:${overlay.props.className ?? ''}:${getOverlayChildKey(overlay.props.children)}`;

  return (
    <div
      key={overlayKey}
      className={cn('absolute z-10', positionClassName, overlay.props.className)}
    >
      {overlay.props.children}
    </div>
  );
}

function getOverlayChildKey(children: ReactNode): string {
  if (!isValidElement(children)) return typeof children === 'string' ? children : 'overlay';
  // Fragments have a symbol for their type. Only inspect names on objects
  // and functions, including memoized and forwarded components.
  const type: unknown = children.type;
  const namedType = (typeof type === 'object' && type !== null) || typeof type === 'function' ? type : null;
  const childType = typeof type === 'string'
    ? type
    : namedType && 'displayName' in namedType && typeof namedType.displayName === 'string'
      ? namedType.displayName
      : namedType && 'name' in namedType && typeof namedType.name === 'string'
        ? namedType.name
        : 'component';
  return `${childType}:${children.key ?? ''}`;
}

function getOverlayPositionClassName(position: ThumbnailOverlayPosition): string {
  if (position === 'top-left') return 'left-1 top-1';
  if (position === 'bottom-left') return 'bottom-1 left-1';
  if (position === 'bottom-right') return 'bottom-1 right-1';
  if (position === 'cover') return 'inset-0';
  return 'right-1 top-1';
}

export const Thumbnail = { Row, Tile, Preview, Body, Caption, Overlay };
