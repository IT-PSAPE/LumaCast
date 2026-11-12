import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { PanelBottom, PanelLeft, PanelRight, Search, Settings } from 'lucide-react';
import { useWorkbench } from '../../contexts/workbench-context';
import type { WorkbenchMode } from '../../types/ui';
import type { PaneId, SplitId } from '@renderer/components/layout/panel-split/workbench-panel-layout';
import { usePanelRoute } from '@renderer/components/layout/panel-split/split-panel';
import { Button, SegmentedControl, WindowChrome, cv } from '@lumacast/ui';
import type { NdiOutputName } from '@lumacast/protocol';
import { useNdi, useNdiOutputStatus } from '@renderer/contexts/app-context';
import { ndiOutputStatusLabel, type NdiOutputStatus } from '@renderer/utils/ndi-output-status';
import { InlineMenuBar } from './inline-menu-bar';
import { OverflowViewMenu } from './overflow-view-menu';
import { castApi } from '@renderer/runtime/cast-gateway';

const isMac = castApi?.platform === 'darwin';
const isLinux = castApi?.platform === 'linux';

// One reading of each output (shared with the status bar): live = red on-air,
// ready = green, unavailable = amber, off = quiet.
const outputDotStyles = cv({
  base: 'inline-block h-2 w-2 rounded-full transition-colors',
  variants: {
    status: {
      live: ['bg-error'],
      ready: ['bg-success'],
      unavailable: ['bg-warning'],
      off: ['bg-tertiary'],
    },
  },
});

const outputBorderStyles = cv({
  base: 'flex items-center gap-1.5 rounded-control border bg-tertiary px-2 py-1 text-sm cursor-pointer transition-colors hover:border-text-muted',
  variants: {
    status: {
      live: ['border-error/40'],
      ready: ['border-success/40'],
      unavailable: ['border-warning/40'],
      off: [],
    },
  },
});

function OutputToggle({ name, label, status, onToggle }: { name: NdiOutputName; label: string; status: NdiOutputStatus; onToggle: () => void }) {
  const text = ndiOutputStatusLabel(label, status);
  return (
    <Button
      variant="ghost"
      onClick={onToggle}
      type="button"
      className={outputBorderStyles({ status: status.kind })}
      aria-pressed={status.kind !== 'off'}
      title={status.kind === 'unavailable' && status.message ? `${text}: ${status.message}` : text}
      data-output={name}
      data-output-status={status.kind}
    >
      <span className={outputDotStyles({ status: status.kind })} aria-hidden="true" />
      <span className="text-primary">{label}</span>
      <span className="sr-only">{`, ${status.kind === 'off' ? 'off' : status.kind}`}</span>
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

export function AppToolbar({ onOpenCommandPalette }: { onOpenCommandPalette: () => void }) {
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
    // Linux keeps its native frame (no hidden title bar), so the bar drops the
    // overlay insets there.
    <WindowChrome data-ui-region="app-toolbar" style={isLinux ? { paddingLeft: 12, paddingRight: 12 } : undefined}>
      <WindowChrome.Start>
        <InlineMenuBar />
        <SegmentedControl value={workbenchMode} onValueChange={handleWorkbenchModeChange} label="Application views">
          <SegmentedControl.Label value="show">Show</SegmentedControl.Label>
          <SegmentedControl.Label value="item-editor">Edit</SegmentedControl.Label>
          <SegmentedControl.Label value="theme-editor">Themes</SegmentedControl.Label>
          <OverflowViewMenu value={workbenchMode} onSelect={handleWorkbenchModeChange} />
        </SegmentedControl>
      </WindowChrome.Start>

      <WindowChrome.Center>
        <div className="min-w-0 max-w-md flex-1 [-webkit-app-region:no-drag]">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open command palette"
            title={`Search commands (${isMac ? '⌘' : 'Ctrl+'}K)`}
            className="group flex h-7 w-full min-w-0 items-center gap-2 rounded-control border border-primary bg-tertiary px-2 text-left text-sm text-tertiary transition-colors hover:border-secondary hover:bg-tertiary hover:text-secondary"
          >
            <Search className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Search commands</span>
            <kbd className="shrink-0 rounded-control border border-primary bg-primary px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-tertiary">
              {isMac ? '⌘K' : 'Ctrl+K'}
            </kbd>
          </button>
        </div>
      </WindowChrome.Center>

      <WindowChrome.End>
        <OutputToggle name="audience" label="Audience" status={outputStatus.audience} onToggle={toggleAudienceOutput} />
        <OutputToggle name="stage" label="Stage" status={outputStatus.stage} onToggle={toggleStageOutput} />

        <PanelVisibilityControls mode={workbenchMode} />

        <Button.Icon label="Settings" onClick={handleOpenSettings}>
          <Settings />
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
          <PanelToggles.Toggle id="left" label="Left" splitId="show-main" paneId="show-left"><PanelLeft size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="show-center" paneId="show-bottom"><PanelBottom size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="show-main" paneId="show-right"><PanelRight size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'item-editor':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="edit-main" paneId="edit-left"><PanelLeft size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="bottom" label="Bottom" splitId="edit-center" paneId="edit-bottom"><PanelBottom size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="edit-main" paneId="edit-right"><PanelRight size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
        </PanelToggles.Root>
      );
    case 'overlay-editor':
    case 'theme-editor':
    case 'stage-editor':
    case 'macro-editor':
      return (
        <PanelToggles.Root>
          <PanelToggles.Toggle id="left" label="Left" splitId="editor-main" paneId="editor-left"><PanelLeft size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
          <PanelToggles.Toggle id="right" label="Right" splitId="editor-main" paneId="editor-right"><PanelRight size={14} strokeWidth={1.5} /></PanelToggles.Toggle>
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

  function handleChange(nextValue: string | string[]) {
    if (!Array.isArray(nextValue)) return;
    for (const toggle of toggles) {
      const active = panelRoute.meta.isPanelVisible(toggle.props.splitId, toggle.props.paneId);
      if (nextValue.includes(toggle.props.id) !== active) {
        panelRoute.actions.togglePanel(toggle.props.splitId, toggle.props.paneId);
      }
    }
  }

  return (
    <SegmentedControl label="Panel visibility" selectionMode="multiple" value={activePanelIds} onValueChange={handleChange}>
      {toggles}
    </SegmentedControl>
  );
}

function PanelToggle({ id, label, splitId, paneId, children }: PanelToggleProps) {
  const panelRoute = usePanelRoute();
  const active = panelRoute.meta.isPanelVisible(splitId, paneId);

  return (
    <SegmentedControl.Icon value={id} title={`${active ? 'Hide' : 'Show'} ${label} panel`}>
      {children}
      <span className="sr-only">{label}</span>
    </SegmentedControl.Icon>
  );
}

const PanelToggles = { Root: PanelTogglesRoot, Toggle: PanelToggle };

function isWorkbenchMode(value: string): value is WorkbenchMode {
  return value === 'show' || value === 'item-editor' || value === 'overlay-editor' || value === 'theme-editor' || value === 'stage-editor' || value === 'macro-editor' || value === 'settings';
}

function assertNever(value: never): never {
  throw new Error(`Unhandled workbench mode: ${String(value)}`);
}
