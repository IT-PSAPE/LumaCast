import {
  useLayoutEffect, useRef, useState,
  type CSSProperties, type Dispatch, type JSX, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction,
} from 'react';
import { Eye, EyeSlash, Lock, LockOpen, Stack, StackSimple, Warning, WarningCircle } from '@phosphor-icons/react';
import { AudioMeter, EmptyState, Input, Label, ListRow, Modal, PointContextMenu, Panel, Button, ScrollArea, Tooltip, cn, usePointContextMenu, type MenuEntry, type MeterZone, CaretDown, CaretRight } from '@lumacast/ui';
import { moveSelectedIds, useMultiSelectionKeyHandler, type SelectionModifiers } from '@lumacast/selection';
import { sourceIcon } from '../source/source-ui';
import { SourceProperties, type SourcePropertiesProps } from './source-properties';
import { AddSourceMenu, SourceActionsMenu } from './sources-dock-menus';
import { DOCK_BODY_VIEWPORT } from './dock-header';
import { buildSourceMenuEntries, clampSourceName, isInteractiveTarget, locateSource, visibleSourceIds, type AddSourceMenuActions, type SourceActions } from './sources-dock-model';
import { useSourceDrag } from './use-source-drag';
import { loudestSide, type StereoLevel } from '../audio/audio-meter-model';
import { focusAndSelectOnMount } from '../shared/focus';
import type { StreamSource } from '@lumacast/stream-model';
import { sourceAvailabilityDescription, type SourceStatus } from '../source/source-availability';
import './sources-dock.css';

// Source meters are linear 0..1 levels, not dB: green to 60%, amber to 85%, red above.
const SOURCE_LEVEL_ZONES: MeterZone[] = [
  { from: 0, tone: 'success' },
  { from: 0.6, tone: 'warning' },
  { from: 0.85, tone: 'error' },
];

export interface SourcesDockProps {
  style?: CSSProperties;
  /** Rule on the trailing edge between neighbouring docks. Default `end`; the last dock passes `none`. */
  divider?: 'none' | 'end';
  resizer?: ReactNode;
  onHide?: () => void;
  sources: StreamSource[];
  selectedSource: StreamSource | null;
  selectedSourceIds: string[];
  collapsedGroupIds: string[];
  setCollapsedGroupIds: Dispatch<SetStateAction<string[]>>;
  meterLevels: Record<string, StereoLevel>;
  /** Current capture/media readiness, keyed by stable source ID. Ready entries are not shown. */
  sourceStatuses?: Readonly<Record<string, SourceStatus>>;
  onSelectSourceRow: (event: SelectionModifiers & { type?: string }, sourceId: string) => void;
  onSelectAllSources?: () => void;
  onClearSourceSelection?: () => void;
  onToggleSourceLock: (sourceId: string) => void;
  onMoveSource: (sourceId: string, direction: -1 | 1) => void;
  onUpdateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;

  /** Opens the source's properties. When omitted, the context menu's "Properties" item just selects the row. */
  onOpenSourceProperties?: (sourceId: string) => void;
  /** Opens the source's filters. When omitted, the context menu's "Filters" item just selects the row. */
  onOpenSourceFilters?: (sourceId: string) => void;
  /** Moves a source to the top/bottom of its sibling stack. When omitted, falls back to repeated single-step moves. */
  onMoveSourceTo?: (sourceId: string, position: 'top' | 'bottom') => void;
  /**
   * Persists a new sibling order after a pointer-drag reorder. `parentId` is
   * the containing group's id, or `null` for a top-level (scene-root) source;
   * `orderedIds` is the *complete* new sibling list in storage order
   * (back-to-front, i.e. the same order as `scene.sources` / a group's
   * `children` — the reverse of the displayed, top-to-bottom row order). When
   * omitted, falls back to repeated `onMoveSource` single-step calls computed
   * from the index delta, so dragging still works before this is wired up.
   */
  onReorderSources?: (parentId: string | null, orderedIds: string[]) => void;

  sourceMenuTriggerRef: { current: HTMLButtonElement | null };
  sourceMenuOpen: boolean;
  setSourceMenuOpen: Dispatch<SetStateAction<boolean>>;
  sourceActionsTriggerRef: { current: HTMLButtonElement | null };
  sourceActionsMenuOpen: boolean;
  setSourceActionsMenuOpen: Dispatch<SetStateAction<boolean>>;

  sourceActions: SourceActions;

  addSourceMenu: AddSourceMenuActions;

  properties: Omit<SourcePropertiesProps, 'source'>;

  /**
   * Draws the dock inside the host's own panels instead of this dock's chrome. The host places `actions` in its
   * header (`addMenu`, and `actionsMenu` when it wants the selection actions too), `body` as the layer list, `properties` (null without a selection) wherever it shows them, and renders
   * `overlays` once. The properties dialog is then not used: the host shows `properties` itself.
   */
  chrome?: (parts: SourcesDockParts) => ReactNode;
}

/** The pieces of the sources dock a host can place in its own panels. */
export interface SourcesDockParts {
  addMenu: ReactNode;
  actionsMenu: ReactNode;
  body: ReactNode;
  properties: ReactNode | null;
  overlays: ReactNode;
}

export function SourcesDock({
  style,
  divider = 'end',
  resizer,
  onHide,
  sources,
  selectedSource,
  selectedSourceIds,
  collapsedGroupIds,
  setCollapsedGroupIds,
  meterLevels,
  sourceStatuses,
  onSelectSourceRow,
  onSelectAllSources,
  onClearSourceSelection,
  onToggleSourceLock,
  onMoveSource,
  onUpdateSource,
  onOpenSourceProperties,
  onOpenSourceFilters,
  onMoveSourceTo,
  onReorderSources,
  sourceMenuTriggerRef,
  sourceMenuOpen,
  setSourceMenuOpen,
  sourceActionsTriggerRef,
  sourceActionsMenuOpen,
  setSourceActionsMenuOpen,
  sourceActions,
  addSourceMenu,
  properties,
  chrome,
}: SourcesDockProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [contextSourceId, setContextSourceId] = useState<string | null>(null);
  const [propertiesOpenForId, setPropertiesOpenForId] = useState<string | null>(null);
  const [lastSelectedSourceId, setLastSelectedSourceId] = useState<string | null>(selectedSource?.id ?? null);
  const contextMenu = usePointContextMenu();
  const treeRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const { dragId, dropIndicator, didDragRef, handleRowPointerDown, cancelDrag } = useSourceDrag({ sources, selectedSourceIds, renamingId, rowRefs, onMoveSource, onReorderSources });
  const skipRenameBlurRef = useRef(false);

  const orderedVisibleIds = visibleSourceIds(sources, collapsedGroupIds);
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selectedSourceIds.length,
    selectAll: onSelectAllSources ?? (() => {}),
    clearSelection: onClearSourceSelection ?? (() => {}),
  });
  const currentFocusId = focusedId && orderedVisibleIds.includes(focusedId)
    ? focusedId
    : (selectedSource && orderedVisibleIds.includes(selectedSource.id) ? selectedSource.id : (orderedVisibleIds[0] ?? null));
  const selectedSourceId = selectedSource?.id ?? null;
  // Paste/duplicate can select a new row while the old row is still focused.
  // Follow that selection only when focus was already in the source tree.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!selectedSourceId || !treeRef.current?.contains(active)
      || (active !== treeRef.current && !active?.matches('[role="treeitem"][aria-selected="false"]'))) return;
    const selectedRow = rowRefs.current.get(selectedSourceId);
    if (selectedRow) {
      selectedRow.focus({ preventScroll: true });
      selectedRow.scrollIntoView?.({ block: 'nearest' });
    }
  }, [selectedSourceId]);

  const contextLocation = contextSourceId ? locateSource(sources, contextSourceId) : null;

  // Properties only open via an explicit action (a row double-click or a
  // menu's Properties/Filters item — see `showSourceProperties`/`showSourceFilters`).
  // Selecting a different source than the one it was opened for closes it, so
  // re-selecting that original source later doesn't silently reopen it.
  if (selectedSourceId !== lastSelectedSourceId) {
    if (propertiesOpenForId !== null && propertiesOpenForId === lastSelectedSourceId) setPropertiesOpenForId(null);
    setLastSelectedSourceId(selectedSourceId);
  }
  const propertiesOpen = selectedSource !== null && propertiesOpenForId === selectedSource.id;

  const selectPlain = (sourceId: string) => {
    const fakeEvent = { ctrlKey: false, metaKey: false, shiftKey: false, type: 'keyboard' };
    onSelectSourceRow(fakeEvent, sourceId);
  };

  const showSourceProperties = (sourceId: string) => {
    setPropertiesOpenForId(sourceId);
    if (onOpenSourceProperties) onOpenSourceProperties(sourceId);
    else selectPlain(sourceId);
  };

  const showSourceFilters = (sourceId: string) => {
    setPropertiesOpenForId(sourceId);
    if (onOpenSourceFilters) onOpenSourceFilters(sourceId);
    else selectPlain(sourceId);
  };

  const beginRename = (source: StreamSource) => {
    skipRenameBlurRef.current = false;
    setFocusedId(source.id);
    setRenamingId(source.id);
    setRenameValue(source.name);
  };

  const commitRename = (source: StreamSource) => {
    const next = clampSourceName(renameValue);
    if (next && next !== source.name) onUpdateSource(source.id, (current) => ({ ...current, name: next }));
    setRenamingId(null);
  };

  const cancelRename = () => {
    skipRenameBlurRef.current = true;
    setRenamingId(null);
  };

  const handleRowContextMenu = (event: ReactMouseEvent<HTMLElement>, source: StreamSource) => {
    if (!selectedSourceIds.includes(source.id)) onSelectSourceRow(event, source.id);
    setFocusedId(source.id);
    setContextSourceId(source.id);
    contextMenu.show({ clientX: event.clientX, clientY: event.clientY, preventDefault: () => event.preventDefault() });
  };

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLElement>, source: StreamSource) => {
    if (renamingId || event.target !== event.currentTarget || event.defaultPrevented || event.nativeEvent.isComposing
      || event.altKey || event.nativeEvent.getModifierState('AltGraph')) return;
    const modifier = properties.platform === 'darwin' ? event.metaKey : event.ctrlKey;
    const other = properties.platform === 'darwin' ? event.ctrlKey : event.metaKey;
    if (other || (modifier && event.shiftKey)) return;
    if (!modifier && !event.shiftKey && event.key === 'Escape' && cancelDrag()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (dragId || properties.working) return;
    if (!modifier && !event.shiftKey && !event.repeat && event.key === 'Enter') {
      event.preventDefault();
      selectPlain(source.id);
      return;
    }
    if (!modifier && !event.shiftKey && !event.repeat && event.key === 'F2') {
      event.preventDefault();
      event.stopPropagation();
      beginRename(source);
      return;
    }
    if (modifier && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const location = locateSource(sources, source.id);
      const displayIds = location ? [...location.siblings].reverse().map((sibling) => sibling.id) : [];
      const at = displayIds.indexOf(source.id);
      if (location && at >= 0) {
        const movingIds = selectedSourceIds.includes(source.id)
          ? selectedSourceIds.filter((id) => displayIds.includes(id))
          : [source.id];
        const movingPositions = displayIds.flatMap((id, index) => movingIds.includes(id) ? [index] : []);
        const edge = event.key === 'ArrowUp' ? Math.min(...movingPositions) : Math.max(...movingPositions);
        const targetAt = edge + (event.key === 'ArrowUp' ? -1 : 1);
        const nextDisplayIds = targetAt < 0 || targetAt >= displayIds.length
          ? displayIds
          : moveSelectedIds(displayIds, source.id, targetAt, new Set(movingIds));
        if (nextDisplayIds.join('|') !== displayIds.join('|')) {
          if (onReorderSources) onReorderSources(location.parentId, [...nextDisplayIds].reverse());
          else onMoveSource(source.id, event.key === 'ArrowUp' ? 1 : -1);
        }
      }
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      const at = orderedVisibleIds.indexOf(source.id);
      if (at < 0) return;
      const nextAt = event.key === 'ArrowDown' ? Math.min(at + 1, orderedVisibleIds.length - 1) : Math.max(at - 1, 0);
      const nextId = orderedVisibleIds[nextAt];
      if (nextId && nextId !== source.id) {
        setFocusedId(nextId);
        if (event.shiftKey) onSelectSourceRow(event, nextId);
        else selectPlain(nextId);
        rowRefs.current.get(nextId)?.focus();
      }
    }
  };

  const handleRowDoubleClick = (event: ReactMouseEvent<HTMLElement>, source: StreamSource) => {
    if (renamingId || isInteractiveTarget(event.target) || event.shiftKey || event.metaKey || event.ctrlKey) return;
    showSourceProperties(source.id);
  };

  const sourceMenuEntries: MenuEntry[] = contextLocation ? buildSourceMenuEntries(contextLocation, { sourceActions, onMoveSource, onMoveSourceTo, onToggleSourceLock, onUpdateSource, beginRename, showSourceProperties, showSourceFilters }) : [];

  const renderSourceRows = (rows: StreamSource[], depth = 0, parentId: string | null = null): JSX.Element[] => {
    const displayIds = [...rows].reverse().map((node) => node.id);
    const isDropLevel = dropIndicator !== null && dropIndicator.parentId === parentId;
    const dropBeforeId = isDropLevel ? (displayIds[dropIndicator!.displayIndex] ?? null) : null;
    const dropAtEnd = isDropLevel && dropIndicator!.displayIndex === displayIds.length && displayIds.length > 0;

    return [...rows].reverse().map((source, displayIndex) => {
      const isGroup = source.kind === 'group';
      const collapsed = collapsedGroupIds.includes(source.id);
      const isLastDisplayed = displayIndex === rows.length - 1;
      const isSelected = selectedSourceIds.includes(source.id);
      const sourceStatus = sourceStatuses?.[source.id];
      const statusDescription = sourceStatus ? sourceAvailabilityDescription(source.name, sourceStatus) : null;
      const dropBefore = dropBeforeId === source.id;
      const dropAfter = isLastDisplayed && dropAtEnd;
      return <div key={source.id}>
        {/* The wrapper only draws the drop indicator; the ListRow surface is the single treeitem and tab stop. */}
        <div
          className={cn(
            'rounded-control border-y border-transparent',
            dropBefore && 'border-t-brand',
            dropAfter && 'border-b-brand',
          )}
          data-drop={dropBefore ? 'before' : dropAfter ? 'after' : undefined}
        >
          <ListRow
            density="compact"
            selected={isSelected}
            actions="always"
            surfaceRef={(el) => {
              if (el) {
                rowRefs.current.set(source.id, el as HTMLDivElement);
                return;
              }
              const row = rowRefs.current.get(source.id);
              rowRefs.current.delete(source.id);
              // Cutting or grouping removes the focused row. Keep the tree
              // available for the next command unless focus has moved elsewhere.
              if (row === document.activeElement) queueMicrotask(() => {
                const tree = treeRef.current;
                if (!tree || row.isConnected || document.activeElement !== document.body) return;
                (tree.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]') ?? tree).focus();
              });
            }}
            surfaceProps={{
              role: 'treeitem',
              'aria-current': undefined,
              'aria-selected': isSelected,
              'aria-level': depth + 1,
              'aria-expanded': isGroup ? !collapsed : undefined,
              'aria-describedby': statusDescription ? `source-status-${source.id}` : undefined,
              tabIndex: source.id === currentFocusId ? 0 : -1,
              className: cn('cursor-grab select-none', dragId === source.id && 'cursor-grabbing opacity-50'),
              onFocus: (event) => { if (event.target === event.currentTarget) setFocusedId(source.id); },
              onClick: (event) => {
                if (didDragRef.current) { didDragRef.current = false; event.preventDefault(); return; }
                onSelectSourceRow(event, source.id);
                setFocusedId(source.id);
              },
              onDoubleClick: (event) => handleRowDoubleClick(event, source),
              onContextMenu: (event) => handleRowContextMenu(event, source),
              onKeyDown: (event) => handleRowKeyDown(event, source),
              onPointerDown: (event) => handleRowPointerDown(event as ReactPointerEvent<HTMLDivElement>, source),
            }}
          >
              <ListRow.Leading>
                {depth > 0 ? <span aria-hidden="true" className="shrink-0" style={{ width: `calc(${depth} * var(--space-3-5))` }} /> : null}
                {isGroup ? <Button.Icon variant="ghost" size="sm" label={`${collapsed ? 'Expand' : 'Collapse'} ${source.name}`} aria-expanded={!collapsed} onClick={(event) => {
                  event.stopPropagation();
                  setCollapsedGroupIds((current) => collapsed ? current.filter((id) => id !== source.id) : [...current, source.id]);
                }}>{collapsed ? <CaretRight /> : <CaretDown />}</Button.Icon> : null}
                <span className="inline-flex size-icon-lg items-center justify-center">{sourceIcon(source.kind, source.mediaKind)}</span>
              </ListRow.Leading>
              <ListRow.Content>
                {renamingId === source.id
                  ? <Input
                      size="sm"
                      className="flex-1 ring-1 ring-focus-ring"
                      aria-label={`Rename source ${source.name}`}
                      ref={focusAndSelectOnMount}
                      value={renameValue}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.nativeEvent.isComposing || event.repeat || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
                        if (event.key !== 'Enter' && event.key !== 'Escape') return;
                        event.preventDefault();
                        if (event.key === 'Enter') commitRename(source);
                        else cancelRename();
                        queueMicrotask(() => {
                          if (document.activeElement === document.body) rowRefs.current.get(source.id)?.focus();
                        });
                      }}
                      onBlur={() => {
                        if (skipRenameBlurRef.current) { skipRenameBlurRef.current = false; return; }
                        commitRename(source);
                      }}
                    />
                  : <Label.sm title={source.name} onDoubleClick={(event) => { event.stopPropagation(); beginRename(source); }}>{source.name}</Label.sm>}
              </ListRow.Content>
              <ListRow.Trailing>
                {meterLevels[source.id] !== undefined && <AudioMeter className="w-8" size="sm" fill="banded" min={0} max={1} zones={SOURCE_LEVEL_ZONES} value={loudestSide(meterLevels[source.id])} label={`${source.name} level`} />}
                {statusDescription && sourceStatus && (sourceStatus.state === 'warning' || sourceStatus.state === 'unavailable')
                  ? <span
                    id={`source-status-${source.id}`}
                    data-source-availability={sourceStatus.state}
                    className={cn('inline-flex shrink-0 items-center', sourceStatus.state === 'warning' ? 'text-warning' : 'text-error')}
                    role="img"
                    aria-label={statusDescription}
                    title={statusDescription}
                  >
                    {sourceStatus.state === 'warning' ? <Warning aria-hidden="true" className="size-icon-sm" /> : <WarningCircle aria-hidden="true" className="size-icon-sm" />}
                  </span>
                  : statusDescription ? <span id={`source-status-${source.id}`} className="sr-only">{statusDescription}</span> : null}
              </ListRow.Trailing>
              <ListRow.Actions>
                <Tooltip content={source.visible ? 'Hide source' : 'Show source'}><Button.Icon variant="ghost" size="sm" label={`Visible ${source.name}`} pressed={source.visible} onClick={(event) => { event.stopPropagation(); onUpdateSource(source.id, (current) => ({ ...current, visible: !current.visible })); }}>
                  {source.visible ? <Eye /> : <EyeSlash />}
                </Button.Icon></Tooltip>
                <Tooltip content={source.locked ? 'Unlock source' : 'Lock source'}><Button.Icon variant="ghost" size="sm" label={`Lock ${source.name}`} pressed={!!source.locked} onClick={(event) => { event.stopPropagation(); onToggleSourceLock(source.id); }}>{source.locked ? <Lock /> : <LockOpen />}</Button.Icon></Tooltip>
              </ListRow.Actions>
          </ListRow>
        </div>
        {isGroup && !collapsed && <div role="group">{renderSourceRows(source.children ?? [], depth + 1, source.id)}</div>}
      </div>;
    });
  };

  const isEmpty = sources.length === 0;

  const addMenu = <AddSourceMenu open={sourceMenuOpen} onOpenChange={setSourceMenuOpen} triggerRef={sourceMenuTriggerRef} menu={addSourceMenu} />;
  const actionsMenu = <SourceActionsMenu open={sourceActionsMenuOpen} onOpenChange={setSourceActionsMenuOpen} triggerRef={sourceActionsTriggerRef} selectedSource={selectedSource} actions={sourceActions} onHide={onHide}
    onProperties={showSourceProperties} onFilters={showSourceFilters} />;
  const body = (
    <ScrollArea className="h-full" viewportClassName={isEmpty ? DOCK_BODY_VIEWPORT : undefined}>
      <div ref={treeRef} data-shortcut-panel="stream-sources" data-source-dragging={dragId || undefined}
        tabIndex={isEmpty ? 0 : -1} className={cn('dock-list-root px-1.5 py-1 focus-visible:ring-2 focus-visible:ring-focus-ring', isEmpty && 'flex grow flex-col')}
        role="tree" aria-label="Sources" aria-multiselectable="true" onKeyDown={(event) => {
          if (dragId || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.altKey || event.shiftKey
            || (properties.platform === 'darwin' ? event.ctrlKey : event.metaKey)
            || (event.target !== event.currentTarget && (event.target as HTMLElement).getAttribute('role') !== 'treeitem')) return;
          if (event.target === event.currentTarget && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const id = event.key === 'ArrowDown' ? orderedVisibleIds[0] : orderedVisibleIds.at(-1);
            if (id) { setFocusedId(id); selectPlain(id); rowRefs.current.get(id)?.focus(); }
            return;
          }
          handleSelectionKeys(event);
        }}>
        {isEmpty && (
          <EmptyState.Root fill className="min-h-fit">
            <EmptyState.Icon><StackSimple className="size-icon-lg" /></EmptyState.Icon>
            <EmptyState.Title>No sources yet</EmptyState.Title>
            <EmptyState.Description>Add a source to this scene.</EmptyState.Description>
          </EmptyState.Root>
        )}
        {renderSourceRows(sources)}
      </div>
    </ScrollArea>
  );
  const contextMenuNode = (
    <PointContextMenu
      open={contextMenu.open}
      position={contextMenu.position}
      entries={sourceMenuEntries}
      label={contextLocation ? `${contextLocation.source.name} options` : 'Source options'}
      onClose={contextMenu.close}
    />
  );

  if (chrome) {
    return <>{chrome({
      addMenu,
      actionsMenu,
      body,
      properties: selectedSource ? <SourceProperties source={selectedSource} {...properties} /> : null,
      overlays: contextMenuNode,
    })}</>;
  }

  return (
    <Panel density="compact" divider={divider} className="relative row-start-1 sources-dock" style={style}>
      <Panel.Header data-dock-handle className="cursor-grab select-none">
        <Panel.HeaderContent>
          <Stack />
          <Label.md tone="primary">Sources</Label.md>
        </Panel.HeaderContent>
        <Panel.HeaderActions>{addMenu}{actionsMenu}</Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body>{body}</Panel.Body>
      {contextMenuNode}
      {propertiesOpen && selectedSource && <Modal
        open
        className="source-properties-modal"
        onClose={() => setPropertiesOpenForId(null)}
      ><Modal.Header><Modal.Title>Source Properties</Modal.Title></Modal.Header>
        <ScrollArea className="min-h-0 flex-1"><SourceProperties source={selectedSource} {...properties} /></ScrollArea>
      </Modal>}
      {resizer}
    </Panel>
  );
}
