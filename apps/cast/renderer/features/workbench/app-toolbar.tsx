import { Gear, SidebarSimple, SquareHalfBottom } from '@phosphor-icons/react';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { useWorkbench } from '../../contexts/workbench-context';
import type { WorkbenchMode } from '../../types/ui';
import type { PaneId, SplitId } from '@renderer/components/layout/panel-split/workbench-panel-layout';
import { usePanelRoute } from '@renderer/components/layout/panel-split/split-panel';
import { Button, cn, SegmentedControl, ToggleGroup, WindowChrome } from '@lumacast/ui';
import { ApplicationMenuButton } from './application-menu-button';
import { OverflowViewMenu } from './overflow-view-menu';
import { MAIN_MODES } from './workbench-modes';
import { castApi } from '@renderer/runtime/cast-gateway';

interface PanelToggleProps {
  id: 'left' | 'right' | 'bottom';
  label: string;
  splitId: SplitId;
  paneId: PaneId;
  children: ReactNode;
}

interface AppToolbarProps {
  /** The stage message bar, in the middle. */
  message?: ReactNode;
  /** The output channels' toggles and panel, first in the end group. */
  outputs?: ReactNode;
  /** The session button and its pop-over, right after the outputs. */
  session?: ReactNode;
}

export function AppToolbar({ message, outputs, session }: AppToolbarProps) {
  const { state: { workbenchMode }, actions: { setWorkbenchMode } } = useWorkbench();
  const platform = castApi.platform;
  const isMac = platform === 'darwin';
  const hasNativeCaption = platform === 'win32' || platform === 'linux';

  function handleWorkbenchModeChange(nextValue: string | string[]) {
    if (Array.isArray(nextValue)) return;
    if (!isWorkbenchMode(nextValue) || nextValue === workbenchMode) return;
    setWorkbenchMode(nextValue);
  }

  function handleOpenSettings() {
    if (workbenchMode !== 'settings') {
      setWorkbenchMode('settings');
    }
  }

  return (
    <WindowChrome
      data-ui-region="app-toolbar"
      platform={isMac || hasNativeCaption ? platform : undefined}
      // The open message bar hangs over the panels below, so the toolbar sits above their resize handles.
      className={cn('z-20', hasNativeCaption && '@container/toolbar flex-wrap items-stretch gap-y-1 py-0.5 *:h-auto')}
      style={hasNativeCaption ? { height: 'auto' } : undefined}
    >
      <WindowChrome.Start>
        {hasNativeCaption && (
          <>
            <ApplicationMenuButton />
            <OverflowViewMenu compact value={workbenchMode} onSelect={handleWorkbenchModeChange} className="@min-[670px]/toolbar:hidden" />
          </>
        )}
        <SegmentedControl value={workbenchMode} onValueChange={handleWorkbenchModeChange} label="Application views" className="@max-[670px]/toolbar:hidden">
          {MAIN_MODES.map(({ id, label, Icon }) => (
            <SegmentedControl.Label key={id} value={id} className="gap-1.5">
              <Icon className="size-icon-md" aria-hidden="true" />
              {label}
            </SegmentedControl.Label>
          ))}
          <OverflowViewMenu value={workbenchMode} onSelect={handleWorkbenchModeChange} />
        </SegmentedControl>
      </WindowChrome.Start>

      <WindowChrome.Center className={cn('overflow-visible', hasNativeCaption && 'min-w-14 px-3')}>{message}</WindowChrome.Center>

      <WindowChrome.End className={hasNativeCaption ? 'max-w-full flex-wrap justify-end pr-2' : undefined}>
        {outputs}
        {session}

        <PanelVisibilityControls mode={workbenchMode} />

        <Button.Icon label="Settings" onClick={handleOpenSettings}>
          <Gear />
        </Button.Icon>
      </WindowChrome.End>
    </WindowChrome>
  );
}

function PanelVisibilityControls({ mode }: { mode: WorkbenchMode }) {
  switch (mode) {
    case 'show':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="show-main" paneId="show-left"><SidebarSimple className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="show-center" paneId="show-bottom"><SquareHalfBottom className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="show-main" paneId="show-right"><SidebarSimple className="size-icon-md" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'stream':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="stream-main" paneId="stream-left"><SidebarSimple className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="stream-center-split" paneId="stream-bottom"><SquareHalfBottom className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="stream-main" paneId="stream-right"><SidebarSimple className="size-icon-md" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'item-editor':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="edit-main" paneId="edit-left"><SidebarSimple className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="edit-center" paneId="edit-bottom"><SquareHalfBottom className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="edit-main" paneId="edit-right"><SidebarSimple className="size-icon-md" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'overlay-editor':
    case 'theme-editor':
    case 'stage-editor':
    case 'automation-editor':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="editor-main" paneId="editor-left"><SidebarSimple className="size-icon-md" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="editor-main" paneId="editor-right"><SidebarSimple className="size-icon-md" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'settings':
      return null;
  }

  return assertNever(mode);
}

function PanelTogglesRoot({ children }: { children: ReactNode }) {
  const panelRoute = usePanelRoute();
  const toggles = Children.toArray(children).filter(
    (child): child is ReactElement<PanelToggleProps> => isValidElement<PanelToggleProps>(child) && child.type === PanelToggle,
  );
  const activePanelIds = toggles
    .filter((toggle) => panelRoute.meta.isPanelVisible(toggle.props.splitId, toggle.props.paneId))
    .map((toggle) => toggle.props.id);

  function handleChange(nextValue: string[]) {
    for (const toggle of toggles) {
      const active = panelRoute.meta.isPanelVisible(toggle.props.splitId, toggle.props.paneId);
      if (nextValue.includes(toggle.props.id) !== active) {
        panelRoute.actions.togglePanel(toggle.props.splitId, toggle.props.paneId);
      }
    }
  }

  return (
    <ToggleGroup aria-label="Panel visibility" value={activePanelIds} onValueChange={handleChange}>
      {toggles}
    </ToggleGroup>
  );
}

function PanelToggle({ id, label, splitId, paneId, children }: PanelToggleProps) {
  const panelRoute = usePanelRoute();
  const active = panelRoute.meta.isPanelVisible(splitId, paneId);

  return (
    <ToggleGroup.Icon value={id} label={`${active ? 'Hide' : 'Show'} ${label} panel`}>
      {children}
      <span className="sr-only">{label}</span>
    </ToggleGroup.Icon>
  );
}

const PanelToggles = { Root: PanelTogglesRoot, Toggle: PanelToggle };

function isWorkbenchMode(value: string): value is WorkbenchMode {
  return value === 'show' || value === 'stream' || value === 'item-editor' || value === 'overlay-editor' || value === 'theme-editor' || value === 'stage-editor' || value === 'automation-editor' || value === 'settings';
}

function assertNever(value: never): never {
  throw new Error(`Unhandled workbench mode: ${String(value)}`);
}
