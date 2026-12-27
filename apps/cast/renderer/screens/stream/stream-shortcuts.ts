import { useCallback, useContext, useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { fileCommandForEvent, hasPrimaryModifier } from '@lumacast/commands';
import { useWorkbenchContext } from '@lumacast/stream-studio';
import { OverlayStackContext } from '@lumacast/ui';
import { useLatest } from '../../hooks/use-latest';
import { useStreamWorkspaceMenu } from './use-stream-workspace-menu';
import { useSceneEditing } from './use-scene-editing';

function interactionActive() {
  return document.querySelector('[data-sortable-dragging], [data-source-dragging], [data-popup-open], [role="menu"]:not([hidden]), [role="dialog"]:not([hidden])') !== null;
}

/** The keys belong to a text field, a shortcut recorder or a web page being used. */
function isTyping(target: HTMLElement) {
  return target.isContentEditable
    || target.closest('input, textarea, select, [contenteditable="true"], [data-shortcuts-scope="ignore"], .browser-interaction-region') !== null;
}

/** Mounted only while the embedded Stream screen is visible. */
export function useStreamPageShortcuts() {
  const { features: { scenes, playlists, program }, platform, runtime, working } = useWorkbenchContext();
  const editing = useSceneEditing();
  const overlays = useContext(OverlayStackContext);
  const [newPlaylistId, setNewPlaylistId] = useState<string | null>(null);
  const current = useLatest({ scenes, playlists, program, runtime, working, editing, overlays });

  const createScene = useCallback(() => {
    const { scenes, working, editing, overlays } = current.current;
    if (!working && !scenes.transition && !overlays?.stack.length && !interactionActive()) editing.createScene();
  }, [current]);
  const createPlaylist = useCallback(() => {
    const { scenes, playlists, working, overlays } = current.current;
    if (!working && !scenes.transition && !overlays?.stack.length && !interactionActive()) setNewPlaylistId(playlists.addPlaylist());
  }, [current]);
  useStreamWorkspaceMenu({ createScene, createPlaylist });

  useEffect(() => {
    const host = platform === 'darwin' ? 'darwin' : 'other';
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
        || event.getModifierState('AltGraph') || current.current.overlays?.stack.length) return;
      const target = event.target instanceof HTMLElement ? event.target : document.activeElement;
      if (!(target instanceof HTMLElement) || target !== document.activeElement || isTyping(target)) return;
      if (event.altKey || !hasPrimaryModifier(event, host)) return;
      const command = fileCommandForEvent(event, host, 'stream');
      const key = event.key.toLowerCase();
      if (command === 'file.newScene' || command === 'file.newPlaylist') {
        event.preventDefault();
        if (command === 'file.newScene') createScene();
        else createPlaylist();
      } else if (!event.shiftKey && key === 'f' && !interactionActive()) {
        const search = target.closest('[data-shortcut-panel="stream-library"]')?.querySelector<HTMLInputElement>('input[aria-label="Search"]');
        if (search) {
          event.preventDefault();
          search.focus();
          search.select();
        }
      }
    }
    // Ahead of the focused control, so that the keys never press that as well.
    function onTransitionKeys(event: KeyboardEvent) {
      if (event.key !== 'Enter' || event.repeat || event.isComposing || event.shiftKey || event.altKey || !hasPrimaryModifier(event, host)) return;
      const target = event.target instanceof HTMLElement ? event.target : document.activeElement;
      if (!(target instanceof HTMLElement) || (isTyping(target) && !target.closest('[data-transition-controls]'))) return;
      const { runtime: { project }, program, scenes, overlays } = current.current;
      if (!project.studioMode) return;
      event.preventDefault();
      event.stopPropagation();
      if (!overlays?.stack.length && !interactionActive() && !scenes.transition && program.canTransition(project.activeSceneId)) scenes.transitionScene();
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keydown', onTransitionKeys, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keydown', onTransitionKeys, true);
    };
  }, [current, platform, createScene, createPlaylist]);

  return newPlaylistId;
}

export function moveStreamRowFocus(event: ReactKeyboardEvent<HTMLElement>) {
  const target = event.target;
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
    || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.getModifierState('AltGraph')
    || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !(target instanceof HTMLElement)
    || (target !== event.currentTarget && !target.hasAttribute('data-stream-row')) || interactionActive()) return;
  const panel = target.closest('[data-shortcut-panel]');
  if (!panel) return;
  const rows = Array.from(panel.querySelectorAll<HTMLElement>('[data-stream-row]'));
  if (rows.length === 0) return;
  const index = rows.indexOf(target);
  const next = index < 0 ? (event.key === 'ArrowUp' ? rows.length - 1 : 0) : index + (event.key === 'ArrowUp' ? -1 : 1);
  event.preventDefault();
  rows[next]?.focus();
}

/** Leave Enter to the row, and plain Space to its keyboard drag sensor when present. */
export function useStreamRowShortcuts<T extends HTMLElement>(
  row: 'scene' | 'playlist' | 'source', id: string,
  rename: () => void,
  { duplicate, lift, remove }: {
    duplicate?: () => void;
    lift?: (event: ReactKeyboardEvent<T>) => void;
    remove?: () => void;
  },
) {
  const { platform, working, features: { scenes } } = useWorkbenchContext();
  const overlays = useContext(OverlayStackContext);
  return {
    'data-stream-row': row,
    'data-stream-row-id': id,
    onKeyDown(event: ReactKeyboardEvent<T>) {
      if (event.defaultPrevented || event.target !== event.currentTarget) return;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (!overlays?.stack.length) moveStreamRowFocus(event);
        return;
      }
      const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      const activation = event.key === 'Enter' || event.key === ' ';
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.getModifierState('AltGraph')
        || event.repeat || overlays?.stack.length || interactionActive()) {
        if (activation) event.preventDefault();
        return;
      }
      if (activation) {
        if (!plain) event.preventDefault();
        else if (event.key === ' ') lift?.(event);
      } else if (plain && event.key === 'F2') {
        event.preventDefault();
        rename();
      } else if (plain && event.key === 'Delete' && remove) {
        event.preventDefault();
        if (!working && !scenes.transition) remove();
      } else if (duplicate && !event.shiftKey && !event.altKey && hasPrimaryModifier(event, platform === 'darwin' ? 'darwin' : 'other') && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        if (!working && !scenes.transition) duplicate();
      }
    },
  };
}
