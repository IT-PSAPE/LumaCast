import { memo, Suspense } from 'react';
import { useWorkbench } from './contexts/workbench-context';
import { useKeyboardShortcuts } from './application/use-keyboard-shortcuts';
import type { WorkbenchMode } from './types/ui';
import { lazyAhead } from './utils/lazy-ahead';

// Show screen is the most common landing surface — keep it eagerly loaded so
// cold open lands on a visible UI without a Suspense flash.
import { ShowScreen } from './screens/show/page';

// Editors and settings are heavyweight (Konva, big inspectors, asset editors)
// and only ever entered from a menu/command. Code-splitting them keeps the
// initial renderer bundle small.
const ItemEditorScreen = lazyAhead(() => import('./screens/item-editor/page').then((m) => m.ItemEditorScreen));
const OverlayEditorScreen = lazyAhead(() => import('./screens/overlay-editor/page').then((m) => m.OverlayEditorScreen));
const ThemeEditorScreen = lazyAhead(() => import('./screens/theme-editor/page').then((m) => m.ThemeEditorScreen));
const StageEditorScreen = lazyAhead(() => import('./screens/stage-editor/page').then((m) => m.StageEditorScreen));
const AutomationEditorScreen = lazyAhead(() => import('./screens/automation-editor/page').then((m) => m.AutomationEditorScreen));
const SettingsScreen = lazyAhead(() => import('./screens/settings/page').then((m) => m.SettingsScreen));

type EditorWorkbenchMode = Exclude<WorkbenchMode, 'show' | 'stream'>;

export function WorkbenchScreenRouter() {
  const { state: { workbenchMode } } = useWorkbench();
  return (
    <>
      <WorkbenchScreen mode={workbenchMode} />
      <KeyboardShortcuts />
    </>
  );
}

/** Follows the live slide, so it is a part of its own: a screen must not render again with it. */
function KeyboardShortcuts() {
  useKeyboardShortcuts();
  return null;
}

const WorkbenchScreen = memo(function WorkbenchScreen({ mode: workbenchMode }: { mode: WorkbenchMode }) {
  switch (workbenchMode) {
    case 'show':
      return <ShowScreen />;
    case 'stream':
      // The Stream screen is rendered by StreamHost, a sibling of this router: the stream runtime must outlive mode
      // changes, so it cannot live in a screen that unmounts with them.
      return null;
    default:
      return (
        <Suspense fallback={null}>
          <EditorScreen mode={workbenchMode} />
        </Suspense>
      );
  }
});

function EditorScreen({ mode }: { mode: EditorWorkbenchMode }) {
  switch (mode) {
    case 'item-editor': return <ItemEditorScreen />;
    case 'overlay-editor': return <OverlayEditorScreen />;
    case 'theme-editor': return <ThemeEditorScreen />;
    case 'stage-editor': return <StageEditorScreen />;
    case 'automation-editor': return <AutomationEditorScreen />;
    case 'settings': return <SettingsScreen />;
  }

  return assertNever(mode);
}

function assertNever(value: never): never {
  throw new Error(`Unhandled workbench mode: ${String(value)}`);
}
