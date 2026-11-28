import {
  useRef, useState,
  type CSSProperties, type Dispatch, type JSX, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type ReactNode, type SetStateAction,
} from 'react';
import {
  ChevronDown, ChevronRight, CircleAlert, Eye, EyeOff, Layers, Layers2, Lock, LockOpen, TriangleAlert,
} from 'lucide-react';
import { EmptyState, Input, Label, Modal, PointContextMenu, Panel, Button, ScrollArea, Tooltip, cn, usePointContextMenu, type MenuEntry } from '@lumacast/ui';
import { moveSelectedIds, useMultiSelectionKeyHandler, type SelectionModifiers } from '@lumacast/selection';
import { sourceIcon } from '../source/source-ui';
import { SourceProperties, type SourcePropertiesProps } from './source-properties';
import { DOCK_BODY_VIEWPORT, STREAM_DOCK_ACTIONS_CLASS, STREAM_DOCK_HEADER_CLASS } from './dock-header';
import { AddSourceMenu, SourceActionsMenu } from './sources-dock-menus';
import { buildSourceMenuEntries, clampSourceName, isInteractiveTarget, locateSource, visibleSourceIds, type AddSourceMenuActions, type SourceActions } from './sources-dock-model';
import { useSourceDrag } from './use-source-drag';
import { focusAndSelectOnMount } from '../shared/focus';
import type { StreamSource } from '../../shared/desktop-api';
import { sourceAvailabilityDescription, type SourceStatus } from '../source/source-availability';
import './sources-dock.css';

export interface SourcesDockProps {
  style?: CSSProperties;
  resizer?: ReactNode;
  onHide: () => void;
  sources: StreamSource[];
  selectedSource: StreamSource | null;
  selectedSourceIds: string[];
  collapsedGroupIds: string[];
  setCollapsedGroupIds: Dispatch<SetStateAction<string[]>>;
  meterLevels: Record<string, number>;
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
}

export function SourcesDock({
  style,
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
}: SourcesDockProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [contextSourceId, setContextSourceId] = useState<string | null>(null);
  const [propertiesOpenForId, setPropertiesOpenForId] = useState<string | null>(null);
  const [lastSelectedSourceId, setLastSelectedSourceId] = useState<string | null>(selectedSource?.id ?? null);
  const contextMenu = usePointContextMenu();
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
  const contextLocation = contextSourceId ? locateSource(sources, contextSourceId) : null;

  // Properties only open via an explicit action (a row double-click or a
  // menu's Properties/Filters item — see `showSourceProperties`/`showSourceFilters`).
  // Selecting a different source than the one it was opened for closes it, so
  // re-selecting that original source later doesn't silently reopen it.
  const selectedSourceId = selectedSource?.id ?? null;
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

  const handleRowContextMenu = (event: ReactMouseEvent<HTMLDivElement>, source: StreamSource) => {
    if (!selectedSourceIds.includes(source.id)) onSelectSourceRow(event, source.id);
    setFocusedId(source.id);
    setContextSourceId(source.id);
    contextMenu.show({ clientX: event.clientX, clientY: event.clientY, preventDefault: () => event.preventDefault() });
  };

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, source: StreamSource) => {
    if (renamingId) return;
    if (event.key === 'Escape' && cancelDrag()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'F2') {
      event.preventDefault();
      event.stopPropagation();
      beginRename(source);
      return;
    }
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      event.stopPropagation();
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

  const handleRowDoubleClick = (event: ReactMouseEvent<HTMLDivElement>, source: StreamSource) => {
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
      return <div className="source-tree-node" key={source.id}>
        <div
          ref={(el) => { if (el) rowRefs.current.set(source.id, el); else rowRefs.current.delete(source.id); }}
          className={`source-row ${isSelected ? 'selected' : ''} ${source.locked ? 'source-locked' : ''} ${isGroup ? 'source-group-row' : ''} ${dragId === source.id ? 'source-dragging' : ''} ${dropBeforeId === source.id ? 'drag-over-before' : ''} ${isLastDisplayed && dropAtEnd ? 'drag-over-after' : ''}`}
          role="treeitem"
          aria-selected={isSelected}
          aria-level={depth + 1}
          aria-expanded={isGroup ? !collapsed : undefined}
          aria-describedby={statusDescription ? `source-status-${source.id}` : undefined}
          style={{ paddingLeft: `calc(var(--space-1-5) + ${depth} * var(--space-3-5))` }}
          tabIndex={source.id === currentFocusId ? 0 : -1}
          onClick={(event) => {
            if (didDragRef.current) { didDragRef.current = false; event.preventDefault(); return; }
            onSelectSourceRow(event, source.id);
            setFocusedId(source.id);
          }}
          onDoubleClick={(event) => handleRowDoubleClick(event, source)}
          onContextMenu={(event) => handleRowContextMenu(event, source)}
          onKeyDown={(event) => handleRowKeyDown(event, source)}
          onPointerDown={(event) => handleRowPointerDown(event, source)}
        >
          {isGroup ? <Button.Icon variant="ghost" size="xs" label={`${collapsed ? 'Expand' : 'Collapse'} ${source.name}`} aria-expanded={!collapsed} onClick={(event) => {
            event.stopPropagation();
            setCollapsedGroupIds((current) => collapsed ? current.filter((id) => id !== source.id) : [...current, source.id]);
          }}>{collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</Button.Icon> : null}
          <span className={`source-type-icon ${source.kind}`}>{sourceIcon(source.kind, source.mediaKind)}</span>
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
                  if (event.key === 'Enter') { event.preventDefault(); commitRename(source); }
                  else if (event.key === 'Escape') { event.preventDefault(); cancelRename(); }
                }}
                onBlur={() => {
                  if (skipRenameBlurRef.current) { skipRenameBlurRef.current = false; return; }
                  commitRename(source);
                }}
              />
            : <Label.xs className="source-label" tone={isSelected ? 'primary' : 'secondary'} weight={isSelected ? 'strong' : 'regular'} title={source.name} onDoubleClick={(event) => { event.stopPropagation(); beginRename(source); }}>{source.name}</Label.xs>}
          {meterLevels[source.id] !== undefined && <span className="source-level-mini"><i style={{ width: `${Math.round((meterLevels[source.id] ?? 0) * 100)}%` }} /></span>}
          {statusDescription && sourceStatus && (sourceStatus.state === 'warning' || sourceStatus.state === 'unavailable')
            ? <span
              id={`source-status-${source.id}`}
              className={`source-availability source-availability--${sourceStatus.state}`}
              role="img"
              aria-label={statusDescription}
              title={statusDescription}
            >
              {sourceStatus.state === 'warning' ? <TriangleAlert aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
            </span>
            : statusDescription ? <span id={`source-status-${source.id}`} className="sr-only">{statusDescription}</span> : null}
          <span className="source-actions">
            <Tooltip content={source.visible ? 'Hide source' : 'Show source'}><Button.Icon variant="ghost" size="xs" label={`Visible ${source.name}`} pressed={source.visible} onClick={(event) => { event.stopPropagation(); onUpdateSource(source.id, (current) => ({ ...current, visible: !current.visible })); }}>
              {source.visible ? <Eye /> : <EyeOff />}
            </Button.Icon></Tooltip>
            <Tooltip content={source.locked ? 'Unlock source' : 'Lock source'}><Button.Icon variant="ghost" size="xs" label={`Lock ${source.name}`} pressed={!!source.locked} onClick={(event) => { event.stopPropagation(); onToggleSourceLock(source.id); }}>{source.locked ? <Lock /> : <LockOpen />}</Button.Icon></Tooltip>
          </span>
        </div>
        {isGroup && !collapsed && <div className="source-children" role="group">{renderSourceRows(source.children ?? [], depth + 1, source.id)}</div>}
      </div>;
    });
  };

  const isEmpty = sources.length === 0;

  return (
    <Panel density="compact" className="dock sources-dock" style={style}>
      <Panel.Header data-dock-handle className={STREAM_DOCK_HEADER_CLASS}>
        <Panel.HeaderContent className="stream-dock-header__title flex min-w-0 items-center gap-1 overflow-visible whitespace-normal">
          <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center text-tertiary [&>svg]:size-4"><Layers /></span>
          <Label.xs className="stream-dock-header__title-text min-w-0 shrink truncate text-primary">Sources</Label.xs>
        </Panel.HeaderContent>
        <Panel.HeaderActions className={STREAM_DOCK_ACTIONS_CLASS}>
          <AddSourceMenu open={sourceMenuOpen} onOpenChange={setSourceMenuOpen} triggerRef={sourceMenuTriggerRef} menu={addSourceMenu} />
          <SourceActionsMenu open={sourceActionsMenuOpen} onOpenChange={setSourceActionsMenuOpen} triggerRef={sourceActionsTriggerRef} selectedSource={selectedSource} actions={sourceActions} onHide={onHide}
            onProperties={showSourceProperties} onFilters={showSourceFilters} />
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body>
      <ScrollArea className="h-full" viewportClassName={isEmpty ? DOCK_BODY_VIEWPORT : undefined}>
      {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- roving tabindex: the focusable treeitem rows own focus; this handler only handles Select All / Clear keys bubbling from them */}
      <div className={cn('dock-list-root px-1.5 py-1', isEmpty && 'flex grow flex-col')} role="tree" aria-label="Sources" aria-multiselectable="true" onKeyDown={handleSelectionKeys}>
        {isEmpty && (
          <EmptyState.Root fill className="min-h-fit">
            <EmptyState.Icon><Layers2 size={18} /></EmptyState.Icon>
            <EmptyState.Title>No sources yet</EmptyState.Title>
            <EmptyState.Description>Add a source to this scene.</EmptyState.Description>
          </EmptyState.Root>
        )}
        {renderSourceRows(sources)}
      </div></ScrollArea>
      </Panel.Body>
      <PointContextMenu
        open={contextMenu.open}
        position={contextMenu.position}
        entries={sourceMenuEntries}
        label={contextLocation ? `${contextLocation.source.name} options` : 'Source options'}
        onClose={contextMenu.close}
      />
      {propertiesOpen && selectedSource && <Modal
        open
        className="source-properties-modal"
        onClose={() => setPropertiesOpenForId(null)}
      ><Modal.Header><Modal.Title>Source Properties</Modal.Title></Modal.Header>
        <SourceProperties source={selectedSource} {...properties} />
      </Modal>}
      {resizer}
    </Panel>
  );
}
