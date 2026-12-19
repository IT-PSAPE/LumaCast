import { Children, useMemo, type HTMLAttributes, type MutableRefObject, type ReactNode } from 'react';
import { cn } from '@lumacast/ui';
import { VirtualizedList } from './virtualized-list';

interface ThumbnailGridProps extends Omit<HTMLAttributes<HTMLDivElement>, 'style' | 'children'> {
  columns: number;
  children: ReactNode;
  className?: string;
}

export function normalizeGridColumns(columns: number): number {
  return Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : 1;
}

export function ThumbnailGrid({ columns, children, className, ...rest }: ThumbnailGridProps) {
  return (
    <div className={cn('grid gap-1', className)} style={{ gridTemplateColumns: `repeat(${normalizeGridColumns(columns)}, minmax(0, 1fr))` }} {...rest} >
      {children}
    </div>
  );
}

interface VirtualizedThumbnailGridProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'style'> {
  columns: number;
  children: ReactNode;
  getScrollElement: () => HTMLElement | null;
  estimateRowSize: number;
  activeIndex?: number | null;
  retainedIndexes?: number[];
  overscan?: number;
  containerClassName?: string;
  scrollToIndexRef?: MutableRefObject<((index: number) => void) | null>;
}

export function VirtualizedThumbnailGrid({
  columns: requestedColumns,
  children,
  getScrollElement,
  estimateRowSize,
  activeIndex = null,
  retainedIndexes = [],
  overscan,
  className,
  containerClassName,
  scrollToIndexRef,
  ...rest
}: VirtualizedThumbnailGridProps) {
  const columns = normalizeGridColumns(requestedColumns);
  const items = useMemo(() => Children.toArray(children), [children]);

  const rows = useMemo(() => {
    const result: ReactNode[][] = [];
    for (let index = 0; index < items.length; index += columns) {
      result.push(items.slice(index, index + columns));
    }
    return result;
  }, [columns, items]);

  const activeRowIndex = activeIndex == null || activeIndex < 0 ? null : Math.floor(activeIndex / columns);
  const retainedRowIndexes = useMemo(
    () => retainedIndexes.filter((index) => index >= 0).map((index) => Math.floor(index / columns)),
    [columns, retainedIndexes],
  );

  return (
    <VirtualizedList
      getScrollElement={getScrollElement}
      estimateSize={estimateRowSize}
      overscan={overscan}
      activeIndex={activeRowIndex}
      retainedIndexes={retainedRowIndexes}
      itemGap={4}
      scrollToIndexRef={scrollToIndexRef}
      className={containerClassName}
      {...rest}
    >
      {rows.map((rowItems, rowIndex) => (
        <ThumbnailGrid key={`row-${rowIndex}`} columns={columns} className={className}>
          {rowItems}
        </ThumbnailGrid>
      ))}
    </VirtualizedList>
  );
}
