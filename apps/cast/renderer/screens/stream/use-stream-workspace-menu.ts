import { useContext, useLayoutEffect, useRef } from 'react';
import { setWorkspaceMenu, type WorkspaceMenu } from '@lumacast/commands';
import { streamSourceTarget, useWorkbenchContext } from '@lumacast/stream-studio';
import { OverlayStackContext } from '@lumacast/ui';

interface StreamCreationActions {
  createScene: () => void;
  createPlaylist: () => void;
}

/** Publish commands only while the Stream page is mounted. Re-evaluate focus
 * on dispatch too: a native menu can outlive a scene, field or selection. */
export function useStreamWorkspaceMenu({ createScene, createPlaylist }: StreamCreationActions) {
  const { features: { sources, scenes, workspace, playlists }, runtime: { project }, working } = useWorkbenchContext();
  const overlays = useContext(OverlayStackContext);
  const unregister = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    function available(): WorkspaceMenu['actions'] {
      const target = document.activeElement;
      if (working || Boolean(overlays?.stack.length)
        || target?.matches('input, textarea, select, [contenteditable="true"]')
        || target?.closest('.browser-interaction-region, [data-shortcuts-scope="ignore"]')
        || document.querySelector('[data-popup-open], [role="menu"]:not([hidden]), [role="dialog"]:not([hidden]), [data-sortable-dragging], [data-source-dragging]')) return {};
      const actions: WorkspaceMenu['actions'] = {};
      if (workspace.undoAvailable) actions['edit.undo'] = workspace.undoSceneEdit;
      if (workspace.redoAvailable) actions['edit.redo'] = workspace.redoSceneEdit;
      if (!scenes.transition) {
        actions['file.newScene'] = createScene;
        actions['file.newPlaylist'] = createPlaylist;
        const id = target?.getAttribute('data-stream-row-id');
        if (id && target?.getAttribute('data-stream-row') === 'scene') actions['edit.duplicate'] = () => { void scenes.duplicateActiveScene(id); };
        if (id && target?.getAttribute('data-stream-row') === 'playlist') actions['edit.duplicate'] = () => { playlists.duplicatePlaylist(id); };
      }
      const panel = streamSourceTarget(target, { sources, project });
      if (panel) actions['edit.selectAll'] = panel.canvas ? sources.selectCanvasSources : sources.selectAllSources;
      if (panel && sources.sourceClipboardAvailable) actions['edit.paste'] = sources.pasteSource;
      if (panel?.selected) {
        actions['edit.copy'] = sources.copySelectedSource;
        if (sources.canCutSelectedSource) actions['edit.cut'] = sources.cutSelectedSource;
        actions['edit.duplicate'] = sources.duplicateSelectedSource;
        actions['edit.delete'] = sources.removeSelectedSource;
        actions['edit.clearSelection'] = sources.clearSourceSelection;
      }
      return actions;
    }
    function publish() {
      const actions = available();
      for (const key of Object.keys(actions) as Array<keyof typeof actions>) {
        actions[key] = () => available()[key]?.();
      }
      unregister.current = setWorkspaceMenu('stream', {
        actions, ownsHistory: true, undoLabel: workspace.undoLabel, redoLabel: workspace.redoLabel,
      });
    }
    publish();
    document.addEventListener('focusin', publish);
    document.addEventListener('focusout', publish);
    return () => {
      document.removeEventListener('focusin', publish);
      document.removeEventListener('focusout', publish);
    };
  }, [createScene, createPlaylist, overlays, playlists, project, scenes, sources, working, workspace]);
  useLayoutEffect(() => () => { unregister.current?.(); }, []);
}
