import { Broadcast, Gear, MagnifyingGlass, PencilSimple, ProjectorScreen, SidebarSimple, SquareHalfBottom } from '@phosphor-icons/react';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { useWorkbench } from '../../contexts/workbench-context';
import type { WorkbenchMode } from '../../types/ui';
import type { PaneId, SplitId } from '@renderer/components/layout/panel-split/workbench-panel-layout';
import { usePanelRoute } from '@renderer/components/layout/panel-split/split-panel';
import { Button, Label, SegmentedControl, StatusDot, ToggleGroup, WindowChrome, cv } from '@lumacast/ui';
import type { NdiOutputName } from '@lumacast/protocol';
import { useNdi, useNdiOutputStatus } from '@renderer/contexts/app-context';
import { ndiOutputStatusLabel, ndiOutputTone, type NdiOutputStatus } from '@renderer/utils/ndi-output-status';
import { InlineMenuBar } from './inline-menu-bar';
import { OverflowViewMenu } from './overflow-view-menu';
import { castApi } from '@renderer/runtime/cast-gateway';

const isMac = castApi?.platform === 'darwin';
const hasNativeCaption = castApi?.platform === 'win32' || castApi?.platform === 'linux';

// Neutral when off, green when on (live or ready), amber when on but failing.
// Never red: the dot (`ndiOutputTone`) and the border follow the same rule.
const outputBorderStyles = cv({
  base: 'border px-2',
  variants: {
    status: {
      live: 'border-success-border',
      ready: 'border-success-border',
      unavailable: 'border-warning-border',
      off: 'border-primary',
    },
  },
});

function OutputToggle({ name, label, status, onToggle }: { name: NdiOutputName; label: string; status: NdiOutputStatus; onToggle: () => void }) {
  const text = ndiOutputStatusLabel(label, status);
  return (
    <Button
      size="sm"
      onClick={onToggle}
      onKeyDown={(event) => {
        // Let the focused toggle handle its activation keys before the global Take shortcut.
        if ((event.key === 'Enter' || event.key === ' ') && !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) {
          event.stopPropagation();
        }
      }}
      className={outputBorderStyles({ status: status.kind })}
      pressed={status.kind !== 'off'}
      title={status.kind === 'unavailable' && status.message ? `${text}: ${status.message}` : text}
      data-output={name}
      data-output-status={status.kind}
    >
      <StatusDot tone={ndiOutputTone[status.kind]} size="md" />
      {label}
    </Button>
  );
}

interface PanelToggleProps {
  id: 'left' | 'right' | 'bottom';
  label: string;
  splitId: SplitId;
  paneId: PaneId;
  children: ReactNode;
}

interface AppToolbarProps {
  onOpenCommandPalette: () => void;
  /** The assistant's icon button, placed between the panel toggles and Settings. */
  assistant?: ReactNode;
}

export function AppToolbar({ onOpenCommandPalette, assistant }: AppToolbarProps) {
  const { state: { workbenchMode }, actions: { setWorkbenchMode } } = useWorkbench();
  const { actions: { toggleAudienceOutput, toggleStageOutput } } = useNdi();
  const outputStatus = useNdiOutputStatus();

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
    <WindowChrome data-ui-region="app-toolbar">
      <WindowChrome.Start>
        <InlineMenuBar />
        {hasNativeCaption ? <OverflowViewMenu compact value={workbenchMode} onSelect={handleWorkbenchModeChange} className="min-[760px]:hidden" /> : null}
        <SegmentedControl value={workbenchMode} onValueChange={handleWorkbenchModeChange} label="Application views" className={hasNativeCaption ? 'max-[760px]:hidden' : undefined}>
          <SegmentedControl.Label value="show" className="gap-1.5">
            <ProjectorScreen weight="duotone" className="size-icon-sm" aria-hidden="true" />
            Show
          </SegmentedControl.Label>
          <SegmentedControl.Label value="stream" className="gap-1.5">
            <Broadcast weight="duotone" className="size-icon-sm" aria-hidden="true" />
            Stream
          </SegmentedControl.Label>
          <SegmentedControl.Label value="item-editor" className="gap-1.5">
            <PencilSimple weight="duotone" className="size-icon-sm" aria-hidden="true" />
            Edit
          </SegmentedControl.Label>
          <OverflowViewMenu value={workbenchMode} onSelect={handleWorkbenchModeChange} />
        </SegmentedControl>
      </WindowChrome.Start>

      <WindowChrome.Center>
        <div className="min-w-0 max-w-md flex-1 [-webkit-app-region:no-drag]">
          <Button
            variant="outline"
            size="sm"
            fullWidth
            onClick={onOpenCommandPalette}
            label="Open command palette"
            title={`Search commands (${isMac ? '⌘' : 'Ctrl+'}K)`}
            className="justify-start max-[899px]:mx-auto max-[899px]:max-w-8 max-[899px]:justify-center max-[899px]:px-1"
          >
            <MagnifyingGlass className="size-icon-sm shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left max-[899px]:hidden">Search commands</span>
            <Label.xs tone="muted" className="shrink-0 max-[899px]:hidden">{isMac ? '⌘K' : 'Ctrl+K'}</Label.xs>
          </Button>
        </div>
      </WindowChrome.Center>

      <WindowChrome.End>
        <OutputToggle name="audience" label="Audience" status={outputStatus.audience} onToggle={toggleAudienceOutput} />
        <OutputToggle name="stage" label="Stage" status={outputStatus.stage} onToggle={toggleStageOutput} />

        <PanelVisibilityControls mode={workbenchMode} />

        {assistant}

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
          <PanelToggles.Toggle id="left" label="Left" splitId="show-main" paneId="show-left"><SidebarSimple className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="show-center" paneId="show-bottom"><SquareHalfBottom className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="show-main" paneId="show-right"><SidebarSimple className="size-icon-sm" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'stream':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="stream-main" paneId="stream-left"><SidebarSimple className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="stream-center-split" paneId="stream-bottom"><SquareHalfBottom className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="stream-main" paneId="stream-right"><SidebarSimple className="size-icon-sm" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'item-editor':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="edit-main" paneId="edit-left"><SidebarSimple className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="edit-center" paneId="edit-bottom"><SquareHalfBottom className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="edit-main" paneId="edit-right"><SidebarSimple className="size-icon-sm" mirrored/></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'overlay-editor':
    case 'theme-editor':
    case 'stage-editor':
    case 'macro-editor':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="editor-main" paneId="editor-left"><SidebarSimple className="size-icon-sm" /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="editor-main" paneId="editor-right"><SidebarSimple className="size-icon-sm" mirrored/></PanelToggles.Toggle>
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
  return value === 'show' || value === 'stream' || value === 'item-editor' || value === 'overlay-editor' || value === 'theme-editor' || value === 'stage-editor' || value === 'macro-editor' || value === 'settings';
}

function assertNever(value: never): never {
  throw new Error(`Unhandled workbench mode: ${String(value)}`);
}
