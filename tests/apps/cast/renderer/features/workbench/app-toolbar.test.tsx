import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { DuotoneIcons } from '@lumacast/ui';
import type { WorkbenchMode } from '../../../../../../apps/cast/renderer/types/ui';
import type { NdiOutputStatus } from '../../../../../../apps/cast/renderer/utils/ndi-output-status';

// Covers the "Application views" switcher narrowing: the workbench shows the
// working modes (Show / Edit) as segments and keeps the asset editors
// (Themes / Overlay / Stage / Automations) behind an icon-only overflow
// trigger that must stay inside the same group, look like a real segment, and
// report its pressed state when the current mode lives behind it.

const mocks = vi.hoisted(() => {
  const workbenchState = { workbenchMode: 'show' as WorkbenchMode };
  return {
    workbenchState,
    workbenchActions: {
      setWorkbenchMode: vi.fn((mode: WorkbenchMode) => { workbenchState.workbenchMode = mode; }),
    },
    isPanelVisible: vi.fn(() => true),
    togglePanel: vi.fn(),
    outputState: { audience: false, stage: false } as Record<string, boolean>,
    setOutputEnabled: vi.fn(),
    outputStatuses: { audience: { kind: 'off' }, stage: { kind: 'off' } } as Record<'audience' | 'stage', NdiOutputStatus>,
    overlayStack: {
      rootElement: null as HTMLElement | null,
      stack: [] as string[],
      baseZIndex: 100,
      register: vi.fn(),
      unregister: vi.fn(),
    },
  };
});

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({
    state: mocks.workbenchState,
    actions: mocks.workbenchActions,
    overlayStack: mocks.overlayStack,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({
    state: { outputState: mocks.outputState },
    actions: { setOutputEnabled: mocks.setOutputEnabled },
  }),
  useNdiOutputStatus: () => mocks.outputStatuses,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => ({ open: vi.fn() }),
}));

vi.mock('../../../../../../apps/cast/renderer/components/layout/panel-split/split-panel', () => ({
  usePanelRoute: () => ({
    meta: { isPanelVisible: mocks.isPanelVisible },
    actions: { togglePanel: mocks.togglePanel },
  }),
}));

// app-toolbar reads window.castApi.platform at module load for the search
// shortcut label, so the global must exist before the component module loads.
(window as unknown as { castApi: { platform: string } }).castApi = { platform: 'darwin' };
const { AppToolbar } = await import('../../../../../../apps/cast/renderer/features/workbench/app-toolbar');
const { OutputToggles } = await import('../../../../../../apps/cast/renderer/features/outputs/output-toggles');
const noCommandPalette = () => undefined;
const assistantTrigger = <button type="button" aria-label="Assistant" />;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.workbenchState.workbenchMode = 'show';
  mocks.outputStatuses = { audience: { kind: 'off' }, stage: { kind: 'off' } };
});

afterEach(() => {
  cleanup();
});

function applicationViewsGroup() {
  return render(<AppToolbar onOpenCommandPalette={noCommandPalette} />, { wrapper: DuotoneIcons }).getByRole('group', { name: 'Application views' });
}

describe('AppToolbar outputs', () => {
  it('reflects and toggles the first output, and leaves the others to the panel', () => {
    const { getByRole, queryByRole, rerender } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} outputs={<OutputToggles />} />);
    const audience = getByRole('button', { name: 'Audience', pressed: false });
    expect(audience).toHaveAccessibleDescription('Audience off');
    expect(audience.querySelector('[aria-hidden="true"]')).toHaveClass('bg-current', 'text-tertiary');
    expect(queryByRole('button', { name: 'Stage' })).toBeNull();

    fireEvent.click(audience);
    expect(mocks.setOutputEnabled.mock.calls).toEqual([['audience', true]]);

    mocks.outputStatuses = { audience: { kind: 'unavailable', reason: 'runtime-missing', message: 'NDI runtime missing' }, stage: { kind: 'live' } };
    rerender(<AppToolbar onOpenCommandPalette={noCommandPalette} outputs={<OutputToggles />} />);
    expect(getByRole('button', { name: 'Audience', pressed: true })).toHaveAccessibleDescription('Audience unavailable: NDI runtime missing');
    expect(getByRole('button', { name: 'Outputs' }).title).toBe('Outputs · Stage live');
  });

  it('keeps activation keys on the focused toggle while other shortcuts still reach the workbench', () => {
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} outputs={<OutputToggles />} />);
    const button = getByRole('button', { name: 'Audience' });
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    try {
      button.focus();
      expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
      expect(fireEvent.keyDown(button, { key: ' ' })).toBe(true);
      expect(shortcut).not.toHaveBeenCalled();
      fireEvent.keyDown(button, { key: 'ArrowRight' });
      expect(shortcut).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', shortcut);
    }
  });
});

describe('AppToolbar output colours', () => {
  const dotOf = (button: HTMLElement) => button.querySelector('[aria-hidden="true"]');

  it.each([
    ['off', 'border-transparent', 'text-tertiary'],
    ['ready', 'border-success-border', 'bg-success'],
    ['live', 'border-success-border', 'bg-success'],
  ] as const)('%s: border and dot follow the neutral / green rule', (kind, border, dot) => {
    mocks.outputStatuses = { audience: { kind }, stage: { kind } };
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} outputs={<OutputToggles />} />);
    const button = getByRole('button', { name: 'Audience' });
    expect(button).toHaveClass(border);
    expect(dotOf(button)).toHaveClass(dot);
  });

  it('shows amber when switched on but failing', () => {
    mocks.outputStatuses = { audience: { kind: 'unavailable', reason: 'error', message: 'Sender failed' }, stage: { kind: 'off' } };
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} outputs={<OutputToggles />} />);
    const audience = getByRole('button', { name: 'Audience' });
    expect(audience).toHaveClass('border-warning-border');
    expect(dotOf(audience)).toHaveClass('bg-warning');
  });

  it.each(['off', 'ready', 'live'] as const)('never uses red in the %s state', (kind) => {
    mocks.outputStatuses = { audience: { kind }, stage: { kind } };
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} outputs={<OutputToggles />} />);
    expect(getByRole('button', { name: 'Audience' }).outerHTML).not.toMatch(/error/);
  });
});

describe('AppToolbar assistant trigger', () => {
  it('sits between the panel toggles and Settings', () => {
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} assistant={assistantTrigger} />);
    const panels = getByRole('group', { name: 'Panel visibility' });
    const assistant = getByRole('button', { name: 'Assistant' });
    const settings = getByRole('button', { name: 'Settings' });
    expect(panels.compareDocumentPosition(assistant) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(assistant.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('AppToolbar "Application views" switcher', () => {
  it('gives Show, Stream and Edit duotone icons before their labels, Stream between the other two', () => {
    const group = within(applicationViewsGroup());
    for (const name of ['Show', 'Stream', 'Edit']) {
      const button = group.getByRole('button', { name });
      expect(button.firstElementChild?.tagName.toLowerCase()).toBe('svg');
      expect(button.firstElementChild).toHaveClass('size-icon-md');
      expect(button.querySelector('svg')?.innerHTML).toContain('opacity');
    }
    const order = ['Show', 'Stream', 'Edit'].map((name) => group.getByRole('button', { name }));
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('switches to Stream mode from the Stream segment and marks it pressed there', () => {
    const { getByRole, rerender } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    fireEvent.click(within(getByRole('group', { name: 'Application views' })).getByRole('button', { name: 'Stream' }));
    expect(mocks.workbenchActions.setWorkbenchMode).toHaveBeenCalledWith('stream');

    mocks.workbenchState.workbenchMode = 'stream';
    rerender(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const updated = within(getByRole('group', { name: 'Application views' }));
    expect(updated.getByRole('button', { name: 'Stream' }).getAttribute('aria-pressed')).toBe('true');
    expect(updated.getByRole('button', { name: 'More views' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('shows only Show, Stream and Edit as group segments, with the asset editors behind the overflow trigger', () => {
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const group = within(getByRole('group', { name: 'Application views' }));

    for (const name of ['Show', 'Stream', 'Edit']) {
      expect(group.getByRole('button', { name })).not.toBeNull();
    }
    for (const name of ['Themes', 'Overlay', 'Stage', 'Automations']) {
      expect(group.queryByRole('button', { name })).toBeNull();
    }
    expect(group.getByRole('button', { name: 'More views' })).not.toBeNull();
  });

  it('still switches the workbench mode from the visible segments', () => {
    const { getByRole, rerender } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const group = within(getByRole('group', { name: 'Application views' }));

    fireEvent.click(group.getByRole('button', { name: 'Edit' }));
    expect(mocks.workbenchActions.setWorkbenchMode).toHaveBeenCalledWith('item-editor');

    rerender(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const updated = within(getByRole('group', { name: 'Application views' }));
    expect(updated.getByRole('button', { name: 'Edit' }).getAttribute('aria-pressed')).toBe('true');
    expect(updated.getByRole('button', { name: 'More views' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('gives the overflow trigger a menu affordance and an accessible name', () => {
    const group = within(applicationViewsGroup());
    const trigger = group.getByRole('button', { name: 'More views' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-pressed')).toBe('false');
  });

  it.each(['theme-editor', 'overlay-editor', 'stage-editor', 'automation-editor'] as const)('marks the overflow trigger as pressed in %s', (mode) => {
    mocks.workbenchState.workbenchMode = mode;
    const group = within(applicationViewsGroup());
    const trigger = group.getByRole('button', { name: 'More views' });
    expect(trigger.getAttribute('aria-pressed')).toBe('true');
  });

  it('lists the hidden screens in the overflow menu and switching from it moves the pressed state to the trigger', () => {
    const { getByRole, rerender } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const group = within(getByRole('group', { name: 'Application views' }));

    fireEvent.click(group.getByRole('button', { name: 'More views' }));
    expect(getByRole('menuitem', { name: 'Themes' })).not.toBeNull();
    expect(getByRole('menuitem', { name: 'Overlay' })).not.toBeNull();
    expect(getByRole('menuitem', { name: 'Stage' })).not.toBeNull();
    expect(getByRole('menuitem', { name: 'Automations' })).not.toBeNull();

    fireEvent.click(getByRole('menuitem', { name: 'Automations' }));
    expect(mocks.workbenchActions.setWorkbenchMode).toHaveBeenCalledWith('automation-editor');

    rerender(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const updated = within(getByRole('group', { name: 'Application views' }));
    expect(updated.getByRole('button', { name: 'More views' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('wires the explicit show-screen panel parts to their split panes', () => {
    mocks.isPanelVisible.mockReturnValue(true);
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const group = within(getByRole('group', { name: 'Panel visibility' }));

    const leftPanel = group.getByRole('button', { name: 'Hide Left panel', pressed: true });
    fireEvent.click(leftPanel);

    expect(mocks.togglePanel).toHaveBeenCalledWith('show-main', 'show-left');
  });

  it('wires the stream-screen panel parts to the Stream split panes', () => {
    mocks.workbenchState.workbenchMode = 'stream';
    mocks.isPanelVisible.mockReturnValue(true);
    const { getByRole } = render(<AppToolbar onOpenCommandPalette={noCommandPalette} />);
    const group = within(getByRole('group', { name: 'Panel visibility' }));

    fireEvent.click(group.getByRole('button', { name: 'Hide Left panel' }));
    fireEvent.click(group.getByRole('button', { name: 'Hide Bottom panel' }));
    fireEvent.click(group.getByRole('button', { name: 'Hide Right panel' }));

    expect(mocks.togglePanel).toHaveBeenNthCalledWith(1, 'stream-main', 'stream-left');
    expect(mocks.togglePanel).toHaveBeenNthCalledWith(2, 'stream-center-split', 'stream-bottom');
    expect(mocks.togglePanel).toHaveBeenNthCalledWith(3, 'stream-main', 'stream-right');
  });
});
