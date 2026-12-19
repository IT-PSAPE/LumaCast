import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  rectSortingStrategy,
  SortableContext,
  type SortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Id } from '@lumacast/kernel';
import { cn } from '@lumacast/ui';
import { createVirtualizedGridSortingStrategy } from './virtualized-grid-sorting-strategy';

// Whole-row drag with a 5px activation distance: a click that never travels
// that far still selects the row and a double-click still opens its rename
// field, so no list needs a dedicated grip. Touch waits 180ms instead, or a
// scroll gesture inside a panel would pick rows up.
const POINTER_ACTIVATION_DISTANCE = 5;
const TOUCH_ACTIVATION_DELAY_MS = 180;
const TOUCH_ACTIVATION_TOLERANCE = 6;
const SORTABLE_KEYBOARD_CODES = { start: ['Space'], end: ['Space'], cancel: ['Escape'] };

export interface SortableListRootProps {
  /** Visible id order — pass `dnd.ids` from useSortableOrder. */
  ids: Id[];
  /** Operator-facing label for drag announcements. */
  getItemLabel?: (id: Id) => string | null | undefined;
  activeId?: Id | null;
  isGroupDrag?: boolean;
  disabled?: boolean;
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragCancel: () => void;
  /** 'vertical' for row lists, 'grid' for thumbnail grids. */
  layout?: 'vertical' | 'grid';
  measuring?: ComponentProps<typeof DndContext>['measuring'];
  virtualizedGrid?: { columns: number } | null;
  virtualizedKeyboard?: {
    columns?: number;
    onMoveToIndex: (index: number) => void;
    scrollToIndex: (index: number) => void;
  } | null;
  dragOverlay?: ReactNode;
  children: ReactNode;
}

export const VIRTUALIZED_SORTABLE_MEASURING = {
  droppable: { strategy: MeasuringStrategy.Always },
} satisfies NonNullable<SortableListRootProps['measuring']>;

const SortableListContext = createContext({ useDragOverlay: false, disabled: false });

function getAnnouncementDestination(
  ids: Id[],
  activeId: Id,
  targetIndex: number,
): { position: number | null; targetId: Id | null } {
  const activeIndex = ids.indexOf(activeId);
  if (activeIndex === -1 || targetIndex < 0 || targetIndex >= ids.length) return { position: null, targetId: null };
  const targetId = targetIndex >= activeIndex ? (ids[targetIndex + 1] ?? null) : (ids[targetIndex] ?? null);
  return { position: targetIndex + 1, targetId };
}

function formatDestinationAnnouncement(ids: Id[], activeId: Id, targetIndex: number, label: (id: Id) => string) {
  const destination = getAnnouncementDestination(ids, activeId, targetIndex);
  if (destination.position == null) return undefined;
  if (destination.targetId == null) return `Moving ${label(activeId)} to position ${destination.position} of ${ids.length}, at the end.`;
  return `Moving ${label(activeId)} to position ${destination.position} of ${ids.length}, before ${label(destination.targetId)}.`;
}

/**
 * Drag-to-reorder context for one list panel. The call site keeps its own
 * scroll container, grid, or flex column.
 */
function Root({
  ids,
  getItemLabel,
  activeId = null,
  isGroupDrag = false,
  disabled = false,
  onDragStart,
  onDragEnd,
  onDragCancel,
  layout = 'vertical',
  measuring,
  virtualizedGrid = null,
  virtualizedKeyboard = null,
  dragOverlay = null,
  children,
}: SortableListRootProps) {
  const virtualizedGridColumns = virtualizedGrid?.columns;
  const virtualizedKeyboardColumns = virtualizedKeyboard?.columns;
  const virtualizedKeyboardMoveToIndex = virtualizedKeyboard?.onMoveToIndex;
  const virtualizedKeyboardScrollToIndex = virtualizedKeyboard?.scrollToIndex;
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const keyboardOptionsRef = useRef({ layout, columns: virtualizedKeyboardColumns ?? virtualizedGridColumns ?? 1, virtualizedKeyboardMoveToIndex, virtualizedKeyboardScrollToIndex });
  keyboardOptionsRef.current = { layout, columns: virtualizedKeyboardColumns ?? virtualizedGridColumns ?? 1, virtualizedKeyboardMoveToIndex, virtualizedKeyboardScrollToIndex };
  const [isDragging, setIsDragging] = useState(false);
  const [keyboardAnnouncement, setKeyboardAnnouncement] = useState('');
  const keyboardActiveIdRef = useRef<Id | null>(null);
  const lastKeyboardIndexRef = useRef(-1);
  const strategy = useMemo<SortingStrategy>(() => {
    if (layout === 'grid' && virtualizedGridColumns !== undefined) {
      return createVirtualizedGridSortingStrategy({ columns: virtualizedGridColumns });
    }
    return layout === 'grid' ? rectSortingStrategy : verticalListSortingStrategy;
  }, [layout, virtualizedGridColumns]);
  const hasOverTargetRef = useRef(false);
  const isKeyboardDragRef = useRef(false);
  const handleRootDragStart = useCallback((event: DragStartEvent) => {
    setIsDragging(true);
    hasOverTargetRef.current = false;
    isKeyboardDragRef.current = Boolean(virtualizedKeyboardMoveToIndex && virtualizedKeyboardScrollToIndex) &&
      typeof KeyboardEvent !== 'undefined' && event.activatorEvent instanceof KeyboardEvent;
    keyboardActiveIdRef.current = String(event.active.id);
    lastKeyboardIndexRef.current = idsRef.current.indexOf(String(event.active.id));
    setKeyboardAnnouncement('');
    onDragStart(event);
  }, [onDragStart, virtualizedKeyboardMoveToIndex, virtualizedKeyboardScrollToIndex]);
  const handleRootDragEnd = useCallback((event: DragEndEvent) => {
    setIsDragging(false);
    setKeyboardAnnouncement('');
    onDragEnd(event);
  }, [onDragEnd]);
  const handleRootDragCancel = useCallback(() => {
    setIsDragging(false);
    setKeyboardAnnouncement('');
    onDragCancel();
  }, [onDragCancel]);
  // Virtual targets may have no mounted droppable, so dnd-kit need not emit
  // onDragOver when their position changes.
  useEffect(() => {
    if (!isDragging || !isKeyboardDragRef.current || keyboardActiveIdRef.current === null) return;
    const id = keyboardActiveIdRef.current;
    const position = ids.indexOf(id);
    if (position < 0 || position === lastKeyboardIndexRef.current) return;
    lastKeyboardIndexRef.current = position;
    const label = getItemLabel?.(id)?.trim() || 'item';
    setKeyboardAnnouncement(`Moving ${label} to position ${position + 1} of ${ids.length}.`);
  }, [getItemLabel, ids, isDragging]);
  const coordinateGetter = useMemo(() => {
    if (!virtualizedKeyboardMoveToIndex || !virtualizedKeyboardScrollToIndex) return sortableKeyboardCoordinates;
    return createVirtualizedKeyboardCoordinateGetter({
      // The sensor retains its initial getter while the list and callbacks change.
      getOptions: () => ({
        ...keyboardOptionsRef.current,
        itemCount: idsRef.current.length,
      }),
      // The active member can land somewhere other than the requested index
      // at a block boundary. The sensor retains its initial options, so read
      // the latest rendered order through a ref.
      getCurrentIndex: (draggedId) => idsRef.current.indexOf(String(draggedId)),
    });
  }, [virtualizedKeyboardMoveToIndex, virtualizedKeyboardScrollToIndex]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: POINTER_ACTIVATION_DISTANCE } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: TOUCH_ACTIVATION_DELAY_MS, tolerance: TOUCH_ACTIVATION_TOLERANCE },
    }),
    useSensor(KeyboardSensor, { coordinateGetter, keyboardCodes: SORTABLE_KEYBOARD_CODES }),
  );
  useEffect(() => {
    if (!isDragging) return;
    // The sensor listens on the document. Ignore a held lift key and modified
    // keys before it can drop, cancel or move the row.
    function guardDragKeys(event: KeyboardEvent) {
      const activation = event.key === ' ' || event.key === 'Enter' || event.key === 'Escape';
      const direction = event.key.startsWith('Arrow');
      if (!activation && !direction) return;
      if (event.key === 'Enter' || event.isComposing || event.metaKey || event.ctrlKey || event.altKey
        || event.shiftKey || (activation && event.repeat)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    document.addEventListener('keydown', guardDragKeys, true);
    return () => document.removeEventListener('keydown', guardDragKeys, true);
  }, [isDragging]);
  const contextValue = useMemo(() => ({ useDragOverlay: dragOverlay !== null, disabled }), [disabled, dragOverlay]);
  const accessibility = useMemo<NonNullable<ComponentProps<typeof DndContext>['accessibility']>>(() => {
    const label = (id: Id) => getItemLabel?.(id)?.trim() || 'item';
    return { announcements: {
      onDragStart({ active }) {
        const position = ids.indexOf(String(active.id));
        if (position < 0) return undefined;
        return `Picked up ${label(String(active.id))}. Current position ${position + 1} of ${ids.length}.`;
      },
      onDragOver({ active, over }) {
        if (isGroupDrag) return undefined;
        if (isKeyboardDragRef.current) return undefined;
        const targetIndex = over ? ids.indexOf(String(over.id)) : ids.indexOf(String(active.id));
        if (targetIndex < 0) return undefined;
        if (targetIndex === ids.indexOf(String(active.id)) && !hasOverTargetRef.current) return undefined;
        hasOverTargetRef.current = true;
        return formatDestinationAnnouncement(ids, String(active.id), targetIndex, label);
      },
      onDragEnd({ active, over }) {
        if (isGroupDrag) return `Dropped ${label(String(active.id))}.`;
        if (isKeyboardDragRef.current) {
          const position = ids.indexOf(String(active.id));
          return position < 0 ? undefined : `Dropped ${label(String(active.id))} at position ${position + 1} of ${ids.length}.`;
        }
        const targetIndex = over ? ids.indexOf(String(over.id)) : ids.indexOf(String(active.id));
        if (targetIndex < 0) return undefined;
        const destination = getAnnouncementDestination(ids, String(active.id), targetIndex);
        if (destination.position == null) return undefined;
        if (destination.targetId == null) return `Dropped ${label(String(active.id))} at position ${destination.position} of ${ids.length}, at the end.`;
        return `Dropped ${label(String(active.id))} at position ${destination.position} of ${ids.length}, before ${label(destination.targetId)}.`;
      },
      onDragCancel({ active }) {
        return `Cancelled dragging ${label(String(active.id))}.`;
      },
    } };
  }, [getItemLabel, ids, isGroupDrag]);

  return (
    <SortableListContext.Provider value={contextValue}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        measuring={measuring}
        accessibility={accessibility}
        onDragStart={handleRootDragStart}
        onDragEnd={handleRootDragEnd}
        onDragCancel={handleRootDragCancel}
      >
        {/* Remains mounted when the active row disappears during a gesture. */}
        {isDragging && <span hidden data-sortable-dragging />}
        {virtualizedKeyboardMoveToIndex && virtualizedKeyboardScrollToIndex && (
          <span className="sr-only" aria-live="polite" aria-atomic="true" data-keyboard-drag-announcement>
            {keyboardAnnouncement}
          </span>
        )}
        <SortableContext
          items={ids}
          disabled={disabled}
          strategy={strategy}
        >
          {children}
        </SortableContext>
        {dragOverlay !== null && activeId !== null && typeof document !== 'undefined'
          ? createPortal(
              <DragOverlay wrapperElement="div" zIndex={2000} className="pointer-events-none">
                <div
                  aria-hidden="true"
                  inert
                  data-drag-overlay-root
                  className="pointer-events-none"
                >
                  {dragOverlay}
                </div>
              </DragOverlay>,
              document.body,
            )
          : null}
      </DndContext>
    </SortableListContext.Provider>
  );
}

function createVirtualizedKeyboardCoordinateGetter({
  getOptions,
  getCurrentIndex,
}: {
  getOptions: () => {
    itemCount: number;
    layout: 'vertical' | 'grid';
    columns: number;
    virtualizedKeyboardMoveToIndex?: (index: number) => void;
    virtualizedKeyboardScrollToIndex?: (index: number) => void;
  };
  getCurrentIndex: (activeId: string | number) => number;
}) {
  return (event: KeyboardEvent, args: Parameters<typeof sortableKeyboardCoordinates>[1]) => {
    const { itemCount, layout, columns, virtualizedKeyboardMoveToIndex, virtualizedKeyboardScrollToIndex } = getOptions();
    const nextIndex = getNextKeyboardIndex({
      code: event.code,
      columns,
      currentIndex: getCurrentIndex(args.active),
      itemCount,
      layout,
    });

    if (nextIndex === null || !virtualizedKeyboardMoveToIndex || !virtualizedKeyboardScrollToIndex) return undefined;

    virtualizedKeyboardMoveToIndex(nextIndex);
    virtualizedKeyboardScrollToIndex(nextIndex);

    return sortableKeyboardCoordinates(event, args) ?? args.currentCoordinates;
  };
}

function getNextKeyboardIndex({
  code,
  columns,
  currentIndex,
  itemCount,
  layout,
}: {
  code: string;
  columns: number;
  currentIndex: number;
  itemCount: number;
  layout: 'vertical' | 'grid';
}) {
  const current = currentIndex;
  if (current === -1) return null;

  if (layout === 'vertical') {
    if (code === 'ArrowDown' && current < itemCount - 1) return current + 1;
    if (code === 'ArrowUp' && current > 0) return current - 1;
    return null;
  }

  const columnCount = Math.max(1, columns);
  if (code === 'ArrowRight' && current < itemCount - 1 && current % columnCount < columnCount - 1) {
    return current + 1;
  }
  if (code === 'ArrowLeft' && current > 0 && current % columnCount > 0) {
    return current - 1;
  }
  if (code === 'ArrowDown' && current + columnCount < itemCount) return current + columnCount;
  if (code === 'ArrowUp' && current - columnCount >= 0) return current - columnCount;

  return null;
}

export interface SortableItemState {
  containerRef: (node: HTMLElement | null) => void;
  containerStyle: CSSProperties;
  isDragging: boolean;
  /**
   * Drag activators plus dnd-kit's a11y attributes (role, tabIndex,
   * aria-roledescription). Spread these on whichever element should start the
   * drag — put them on an element that is already interactive rather than on a
   * wrapper around it, so the row keeps a single tab stop.
   */
  handleProps: Record<string, unknown>;
}

/**
 * Escape hatch for rows that are already an interactive element (a real
 * `<button>` row, a thumbnail tile with its own props contract): take the
 * pieces and wire them up by hand. Row lists made of plain divs should use
 * `SortableList.Item` instead.
 */
export function useSortableItem(id: Id, disabled: boolean | { draggable: true; droppable: true } = false): SortableItemState {
  const { useDragOverlay, disabled: listDisabled } = useContext(SortableListContext);
  // Passing false to useSortable overrides its parent context's disabled flag.
  const isDisabled = Boolean(disabled || listDisabled);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: listDisabled ? { draggable: true, droppable: true } : disabled || undefined,
  });
  const isSourceDragging = isDragging && !useDragOverlay;
  const containerStyle = useMemo<CSSProperties>(() => ({
    transform: CSS.Transform.toString(transform),
    transition,
    // Lift the dragged row above its neighbours; without the positioning
    // context a transformed sibling can paint over it mid-drag.
    zIndex: isDragging ? 40 : undefined,
    position: isDragging ? 'relative' : undefined,
    // With a drag overlay, the floating copy is the row you are dragging, so
    // hide the source: its slot reads as the gap the drop will fill instead of
    // a second copy of the same row sliding through the list. The row keeps its
    // box either way — collision detection measures it. Lists with no overlay
    // drag the row itself, so it stays fully opaque.
    opacity: isDragging && useDragOverlay ? 0 : undefined,
  }), [isDragging, transform, transition, useDragOverlay]);
  const handleProps = useMemo<Record<string, unknown>>(
    () => {
      // Keep the pressed marker until the gesture ends. A concurrent deletion
      // can disable the list while the keyboard sensor still owns Escape.
      if (isDisabled) return isDragging ? attributes : {};
      const keyDown = listeners?.onKeyDown;
      return {
        ...attributes,
        ...listeners,
        ...(keyDown ? { onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
          if (event.target !== event.currentTarget || event.key !== ' ' || event.repeat
            || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          keyDown(event);
        } } : {}),
      };
    },
    [attributes, isDisabled, isDragging, listeners],
  );

  return {
    containerRef: setNodeRef,
    containerStyle,
    isDragging: isSourceDragging,
    handleProps,
  };
}

export interface SortableListItemProps {
  id: Id;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

/** One draggable row: a plain wrapper that is itself the drag handle. */
function Item({ id, disabled = false, className, children }: SortableListItemProps) {
  const { containerRef, containerStyle, isDragging, handleProps } = useSortableItem(id, disabled);

  return (
    <div
      ref={containerRef}
      style={containerStyle}
      {...handleProps}
      data-dragging={isDragging || undefined}
      className={cn(!disabled && 'cursor-grab active:cursor-grabbing', className)}
    >
      {children}
    </div>
  );
}

export const SortableList = { Root, Item };
