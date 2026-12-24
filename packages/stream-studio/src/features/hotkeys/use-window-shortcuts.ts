import { useEffect, useRef } from 'react';
import type { StreamAPI, StreamProject } from '@lumacast/stream-model';
import type { SourceShortcutActions } from '../../source/source-shortcuts';
import { isSourceTransformableInTree, sourceRowOrder } from '../../source/source-selection';

export interface WindowShortcuts {
  api: StreamAPI;
  project: StreamProject | null;
  sources: SourceShortcutActions;
  working: boolean;
  undoSceneEdit: () => void;
  redoSceneEdit: () => void;
  /** Omitted when a hosting application owns Settings. */
  openSettings?: () => void;
  windowShortcutsEnabled?: { readonly current: boolean };
}

const DIRECTIONS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const CANVAS_STEPS = { PageUp: 'previous', PageDown: 'next', Home: 'first', End: 'last' } as Readonly<Record<string, 'previous' | 'next' | 'first' | 'last' | undefined>>;

/** The scene editor is a dialog with a canvas and a source list of its own, so the source keys work inside it. */
export function dialogBlocks(target: Element | null): boolean {
  const dialogs = [...document.querySelectorAll('[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])')];
  const editor = dialogs.length === 1 ? dialogs[0]!.querySelector('[data-scene-editor]') : null;
  return editor ? !editor.contains(target) : dialogs.length > 0 || !!target?.closest('[role="dialog"]');
}

function blocked(target: Element | null, context: WindowShortcuts) {
  return context.windowShortcutsEnabled?.current === false || context.working || !context.project
    || (target instanceof HTMLElement && target.isContentEditable)
    || !!target?.closest('input, textarea, select, [contenteditable="true"], [data-shortcuts-scope="ignore"], .browser-interaction-region, [role="menu"], [role="menubar"]')
    || dialogBlocks(target)
    || document.querySelector('[data-popup-open], [role="menu"]:not([hidden]), [data-sortable-dragging], [data-source-dragging]') !== null;
}

/** Only the canvas itself and the source tree own source-editing commands.
 * Never borrow the last selection when a toolbar, mixer or child button has focus. */
export function streamSourceTarget(target: Element | null, { sources, project }: Pick<WindowShortcuts, 'sources' | 'project'>) {
  const canvas = target?.matches('[data-shortcut-panel="stream-canvas"]');
  const tree = target?.matches('[data-shortcut-panel="stream-sources"], [data-shortcut-panel="stream-sources"] [role="treeitem"]');
  if (!canvas && !tree) return null;
  const scene = project?.scenes.find((candidate) => candidate.id === project.activeSceneId);
  if (!scene) return null;
  const preview = target?.getAttribute('data-stream-preview');
  if (preview && preview !== scene.id) return null;
  const selected = sources.selectedSource;
  const visible = tree ? new Set(sourceRowOrder(scene.sources, sources.collapsedGroupIds)) : null;
  const ownsSelection = selected && sources.selectedSourceIds.includes(selected.id)
    && (target?.getAttribute('role') !== 'treeitem' || target.getAttribute('aria-selected') === 'true')
    && sources.selectedSourceIds.every((id) => visible ? visible.has(id) : isSourceTransformableInTree(scene.sources, id));
  return { canvas, tree, selected: ownsSelection ? selected : null };
}

type Nudge = { signature: string; group: string; target: Element };

export function useWindowShortcuts(options: WindowShortcuts) {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    let nudge: Nudge | null = null;
    const endNudge = () => { nudge = null; };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.repeat) endNudge();
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return;
      const context = latest.current;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target !== document.activeElement || blocked(target, context)) return;
      const { sources, api } = context;
      const primary = api.platform === 'darwin' ? event.metaKey : event.ctrlKey;
      const other = api.platform === 'darwin' ? event.ctrlKey : event.metaKey;
      if (other || (primary && event.altKey)) return;
      const key = event.key.toLowerCase();
      const run = (action: (() => void) | undefined) => {
        if (!action || event.repeat) return;
        event.preventDefault();
        action();
      };
      if (primary) {
        if (key === 'z') return run(event.shiftKey ? context.redoSceneEdit : context.undoSceneEdit);
        if (!event.shiftKey && key === 'y') return run(context.redoSceneEdit);
        if (!event.shiftKey && key === ',') return run(context.openSettings);
      }
      const panel = streamSourceTarget(target, context);
      if (!panel || !target) return;
      if (primary && !event.shiftKey) {
        if (key === 'a') return run(panel.canvas ? sources.selectCanvasSources : sources.selectAllSources);
        if (key === 'v' && sources.sourceClipboardAvailable) return run(sources.pasteSource);
      }
      if (!primary && !event.altKey && !event.shiftKey) {
        if (panel.tree && key === 'a') return run(() => sources.setSourceMenuOpen(true));
        if (key === 'escape') return run(sources.canvasEdit ? sources.endCanvasEdit : sources.clearSourceSelection);
        if (panel.canvas && key === 'enter') return run(sources.canvasEdit ? sources.endCanvasEdit : sources.editSelectedSource);
        const step = panel.canvas && CANVAS_STEPS[event.key];
        if (step) return run(() => sources.stepCanvasSelection(step));
      }
      const { selected } = panel;
      if (!selected) return;
      if (primary) {
        if (key === 'g') {
          if (event.shiftKey && selected.kind === 'group' && sources.selectedSourceIds.length === 1) run(sources.ungroupSelectedSource);
          if (!event.shiftKey && sources.canGroupSelectedSources) run(sources.groupSelectedSources);
          return;
        }
        if (event.shiftKey) return;
        if (key === 'd') return run(sources.duplicateSelectedSource);
        if (key === 'c' && !window.getSelection()?.toString()) return run(sources.copySelectedSource);
        if (key === 'x') return run(sources.cutSelectedSource);
        return;
      }
      if (!event.shiftKey && !event.altKey && key === 'delete') return run(sources.removeSelectedSource);
      if (!panel.canvas) return;
      if (event.shiftKey && !event.altKey && sources.selectedSourceIds.length === 1 && selected.kind !== 'group') {
        if (key === 'f') return run(() => sources.fitSource(selected));
        if (key === 's') return run(() => sources.stretchSource(selected));
        if (key === 'c') return run(() => sources.centerSource(selected));
        if (key === 'r') return run(() => sources.resetSourceTransform(selected));
      }

      const axis = DIRECTIONS[event.key];
      if (!axis) return;
      const signature = JSON.stringify([event.key, event.altKey, event.shiftKey, context.project?.activeSceneId, sources.selectedSourceIds]);
      if (!event.repeat) nudge = { signature, group: crypto.randomUUID(), target };
      if (nudge?.signature !== signature || target !== nudge.target) return;
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      const move = event.altKey ? sources.resizeSelectedSources : sources.nudgeSelectedSources;
      move(axis[0] * step, axis[1] * step, nudge.group);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', endNudge);
    window.addEventListener('blur', endNudge, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', endNudge);
      window.removeEventListener('blur', endNudge, true);
    };
  }, []);
}
