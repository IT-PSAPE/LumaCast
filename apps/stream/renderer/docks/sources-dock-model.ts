import type { MenuEntry } from '@lumacast/ui';
import type { MediaKind, StreamScene, StreamSource } from '../../shared/desktop-api';
import { primaryShortcutLabel, type DesktopAudioCaptureMode, type StreamPlatform } from '../../shared/platform-capabilities';
import { supportsSourceTransform } from '../source/source-ui';

export const RENAME_MIN_LENGTH = 1;
export const RENAME_MAX_LENGTH = 120;

// Pointer movement (px) a row must travel before a press becomes a drag
// rather than a click (matches scenes-dock.tsx).
export const DRAG_THRESHOLD = 4;

export interface SourceLocation {
  source: StreamSource;
  siblings: StreamSource[];
  index: number;
  /** The containing group's id, or `null` for a top-level (scene-root) source. */
  parentId: string | null;
}

/** Finds a source anywhere in the tree (including inside groups), with its siblings, index and parent id. */
export function locateSource(nodes: StreamSource[], id: string, parentId: string | null = null): SourceLocation | null {
  const index = nodes.findIndex((node) => node.id === id);
  if (index >= 0) return { source: nodes[index]!, siblings: nodes, index, parentId };
  for (const node of nodes) {
    if (node.kind === 'group') {
      const found = locateSource(node.children ?? [], id, node.id);
      if (found) return found;
    }
  }
  return null;
}

/** True when the event originated on a button or input inside the row, which should not start a drag/open the panel. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.('button, input');
}

export interface SourceDragState {
  id: string;
  startX: number;
  startY: number;
  active: boolean;
  /** The dragged row's parent id — drops are only valid among these same siblings. */
  parentId: string | null;
  /** The dragged row's sibling ids in storage order (back-to-front). */
  storageIds: string[];
  /** The same siblings in display order (top-to-bottom, front-most first). */
  displayIds: string[];
  movingIds: string[];
}

export interface SourceDropIndicator {
  parentId: string | null;
  /** Display-order index (0..siblings.length) where the drop-indicator line sits. */
  displayIndex: number;
}

/** Row ids in the exact top-to-bottom order they render in, respecting collapsed groups. */
export function visibleSourceIds(nodes: StreamSource[], collapsedGroupIds: string[]): string[] {
  const ids: string[] = [];
  for (const source of [...nodes].reverse()) {
    ids.push(source.id);
    if (source.kind === 'group' && !collapsedGroupIds.includes(source.id)) {
      ids.push(...visibleSourceIds(source.children ?? [], collapsedGroupIds));
    }
  }
  return ids;
}

export function clampSourceName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < RENAME_MIN_LENGTH || trimmed.length > RENAME_MAX_LENGTH) return null;
  return trimmed;
}


export interface SourceActions {
  sourceClipboardAvailable: boolean;
  working: boolean;
  canGroupSelectedSources: boolean;
  onCopySource: (sourceId?: string) => void;
  onPasteSource: () => void;
  onGroupSources: () => void;
  onUngroupSource: (sourceId?: string) => void;
  onFitSource: (source: StreamSource) => void;
  onCenterSource: (source: StreamSource) => void;
  onStretchSource: (source: StreamSource) => void;
  onResetTransform: (source: StreamSource) => void;
  onRemoveSelectedSource: () => void;
}

export interface AddSourceMenuActions {
  onAddNdi?: () => void;
  desktopAudioMode: DesktopAudioCaptureMode;
  applicationAudioSupported: boolean;
  onOpenCapturePicker: (kind: 'screen' | 'window' | 'audio', targetSourceId?: string) => void;
  onAddSystemAudioCapture: (targetSourceId?: string) => void;
  onOpenApplicationAudioPicker: (targetSourceId?: string) => void;
  onAddCamera: () => void;
  onAddMicrophone: () => void;
  onAddMedia: (kind: MediaKind) => void;
  onAddSlideshow: () => void;
  onAddPresentation: () => void;
  onOpenBrowserDialog: () => void;
  onAddText: () => void;
  onAddColor: () => void;
  referenceableScenes: StreamScene[];
  onAddSceneReference: (scene: StreamScene) => void;
}

export interface SourceMenuDeps {
  shortcutPlatform: StreamPlatform;
  sourceActions: SourceActions;
  onMoveSource: (sourceId: string, direction: -1 | 1) => void;
  onMoveSourceTo?: (sourceId: string, position: 'top' | 'bottom') => void;
  onToggleSourceLock: (sourceId: string) => void;
  onUpdateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
  beginRename: (source: StreamSource) => void;
  showSourceProperties: (sourceId: string) => void;
  showSourceFilters: (sourceId: string) => void;
}

/** Right-click menu for one source row, including order, transform, copy/paste and group entries. */
export function buildSourceMenuEntries({ source, siblings, index }: SourceLocation, deps: SourceMenuDeps): MenuEntry[] {
  const {
    shortcutPlatform, sourceActions, onMoveSource, onMoveSourceTo, onToggleSourceLock, onUpdateSource, beginRename, showSourceProperties, showSourceFilters,
  } = deps;
    const transformDisabled = !supportsSourceTransform(source) || !!source.locked;
    const atTop = index === siblings.length - 1;
    const atBottom = index === 0;
    const moveToTop = () => {
      if (onMoveSourceTo) { onMoveSourceTo(source.id, 'top'); return; }
      for (let i = index; i < siblings.length - 1; i += 1) onMoveSource(source.id, 1);
    };
    const moveToBottom = () => {
      if (onMoveSourceTo) { onMoveSourceTo(source.id, 'bottom'); return; }
      for (let i = index; i > 0; i -= 1) onMoveSource(source.id, -1);
    };
    return [
      { id: 'rename', label: 'Rename', shortcut: 'F2', onSelect: () => beginRename(source) },
      { id: 'remove', label: 'Remove', shortcut: 'Delete', danger: true, onSelect: sourceActions.onRemoveSelectedSource },
      { separator: true },
      { id: 'properties', label: 'Properties', onSelect: () => showSourceProperties(source.id) },
      { id: 'filters', label: 'Filters', onSelect: () => showSourceFilters(source.id) },
      { separator: true },
      {
        id: 'order',
        label: 'Order',
        children: [
          { id: 'order.up', label: 'Move Up', disabled: atTop, onSelect: () => onMoveSource(source.id, 1) },
          { id: 'order.down', label: 'Move Down', disabled: atBottom, onSelect: () => onMoveSource(source.id, -1) },
          { separator: true },
          { id: 'order.top', label: 'Move to Top', disabled: atTop, onSelect: moveToTop },
          { id: 'order.bottom', label: 'Move to Bottom', disabled: atBottom, onSelect: moveToBottom },
        ],
      },
      {
        id: 'transform',
        label: 'Transform',
        disabled: transformDisabled,
        children: [
          { id: 'transform.fit', label: 'Fit to Screen', shortcut: primaryShortcutLabel(shortcutPlatform, 'F'), onSelect: () => sourceActions.onFitSource(source) },
          { id: 'transform.stretch', label: 'Stretch to Screen', shortcut: primaryShortcutLabel(shortcutPlatform, 'S'), onSelect: () => sourceActions.onStretchSource(source) },
          { id: 'transform.center', label: 'Center to Screen', shortcut: primaryShortcutLabel(shortcutPlatform, 'D'), onSelect: () => sourceActions.onCenterSource(source) },
          { id: 'transform.reset', label: 'Reset Transform', shortcut: primaryShortcutLabel(shortcutPlatform, 'R'), onSelect: () => sourceActions.onResetTransform(source) },
        ],
      },
      { separator: true },
      { id: 'copy', label: 'Copy', shortcut: primaryShortcutLabel(shortcutPlatform, 'C'), onSelect: () => sourceActions.onCopySource(source.id) },
      { id: 'paste', label: 'Paste', shortcut: primaryShortcutLabel(shortcutPlatform, 'V'), disabled: !sourceActions.sourceClipboardAvailable || sourceActions.working, onSelect: sourceActions.onPasteSource },
      { separator: true },
      source.kind === 'group'
        ? { id: 'ungroup', label: 'Ungroup', onSelect: () => sourceActions.onUngroupSource(source.id) }
        : { id: 'group', label: 'Group Selected', disabled: !sourceActions.canGroupSelectedSources, onSelect: sourceActions.onGroupSources },
      { separator: true },
      { id: 'lock', label: source.locked ? 'Unlock' : 'Lock', checked: !!source.locked, onSelect: () => onToggleSourceLock(source.id) },
      { id: 'visibility', label: source.visible ? 'Hide' : 'Show', checked: source.visible, onSelect: () => onUpdateSource(source.id, (current) => ({ ...current, visible: !current.visible })) },
    ];
  }
