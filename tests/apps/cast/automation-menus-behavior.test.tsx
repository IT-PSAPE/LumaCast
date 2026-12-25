// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation, Cue, TriggerBinding } from '@lumacast/automation';
import type { StreamShortcutProfile } from '@lumacast/stream-model';
import { useNativeShortcuts } from '@renderer/runtime/native-shortcuts';
import { SlideAutomationMenu } from '../../../apps/cast/renderer/features/automation/slide-automation-menu';
import { SlideBindingsMenu } from '../../../apps/cast/renderer/features/automation/slide-bindings-menu';
import { SlideBindingsBadge } from '../../../apps/cast/renderer/features/automation/slide-bindings-badge';
import { AutomationBinPanel } from '../../../apps/cast/renderer/features/automation/automation-bin-panel';
import { CueIcon, AutomationIcon } from '../../../apps/cast/renderer/features/automation/cue-icons';

const fixture = vi.hoisted(() => ({
  state: { cues: [] as Cue[], automations: [] as Automation[], bindings: [] as TriggerBinding[], isLoading: false, currentAutomationId: null as string | null },
  content: { overlays: [] as { id: string; name: string }[], stages: [] as { id: string; name: string }[], mediaAssets: [] as { id: string; name: string; type: string }[], timers: [] as { id: string; name: string; kind: string }[] },
  controls: { searchValue: '', viewMode: 'grid', grid: null as { value: number } | null },
  actions: {
    ensureCue: vi.fn(), createBinding: vi.fn(), deleteBinding: vi.fn(), setCurrentAutomationId: vi.fn(),
    runAutomation: vi.fn(), deleteAutomation: vi.fn(), duplicateAutomation: vi.fn(), updateAutomationFields: vi.fn(),
  },
  workbench: vi.fn(), stage: vi.fn(), overlay: vi.fn(), confirm: vi.fn(),
}));

vi.mock('@lumacast/ui', async () => {
  const cn = (await import('../../../packages/ui/src/cn')).cn;
  const cv = (await import('../../../packages/ui/src/cv')).cv;
  const { InlineRenameInput } = await import('../../../packages/ui/src/inline-rename-input');
  const { RenameField } = await import('../../../packages/ui/src/rename-field');
  const Pass = ({ children }: { children: ReactNode }) => <>{children}</>;
  const ContextMenu = {
    Root: Pass, Portal: Pass, Menu: Pass, Separator: () => <hr />,
    Submenu: ({ label, disabled, children }: { label: ReactNode; disabled?: boolean; children: ReactNode }) =>
      <fieldset data-submenu disabled={disabled}><legend>{label}</legend>{children}</fieldset>,
    Item: ({ children, onSelect, disabled }: { children: ReactNode; onSelect?: () => void; disabled?: boolean }) =>
      <button type="button" disabled={disabled} onClick={onSelect}>{children}</button>,
  };
  return {
    cn, cv, ContextMenu, InlineRenameInput, RenameField, List: () => <svg />, ArrowRight: () => <svg />, ClockCounterClockwise: () => <svg />,
    useConfirm: () => fixture.confirm,
    useContextMenuTrigger: ({ onDelete }: { onDelete: () => void }) => ({
      ref: () => undefined,
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.target === event.currentTarget && (event.key === 'Delete' || event.key === 'Backspace')) onDelete();
      },
    }),
    MenuEntries: ({ entries }: { entries: { id: string; label: string; checked?: boolean; onSelect: () => void }[] }) =>
      <>{entries.map((entry) => <button key={entry.id} type="button" aria-pressed={entry.checked} onClick={entry.onSelect}>{entry.label}</button>)}</>,
  };
});
vi.mock('../../../apps/cast/renderer/features/automation/automation-context', () => ({
  useAutomation: () => ({
    state: fixture.state,
    actions: {
      ...fixture.actions,
      getBindingsForSourceTriggers: (types: TriggerBinding['triggerType'][], id: string) =>
        fixture.state.bindings.filter((entry) => entry.sourceId === id && types.includes(entry.triggerType)),
    },
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => fixture.content }));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => ({ setCurrentOverlayId: fixture.overlay }),
  useStageEditor: () => ({ setCurrentStageId: fixture.stage }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setWorkbenchMode: fixture.workbench } }),
}));
vi.mock('../../../apps/cast/renderer/components/controls/bin-controls', () => ({
  useBinControls: () => ({ state: fixture.controls }),
}));
vi.mock('../../../apps/cast/renderer/components/layout/collection-layout', () => ({
  BinPanelLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const automation = (id: string, name: string): Automation => ({
  id, name, description: '', steps: [], order: 0, scopeLevel: 'global', onScopeExit: 'none',
  loopEnabled: false, loopCount: null, createdAt: '', updatedAt: '',
});
const cue = (id: string, kind: Cue['kind'], payload: Cue['payload']): Cue =>
  ({ id, kind, payload, failurePolicy: 'continue', createdAt: '', updatedAt: '' });
const binding = (id: string, triggerType: TriggerBinding['triggerType'], targetType: TriggerBinding['targetType'], targetId: string): TriggerBinding =>
  ({ id, triggerType, sourceId: 'slide', targetType, targetId, config: {}, enabled: true, createdAt: '', updatedAt: '' });
function group(label: string) {
  const legend = screen.getByText(label, { selector: 'legend' });
  const result = legend.closest<HTMLElement>('[data-submenu]');
  if (!result) throw new Error('Missing submenu ' + label);
  return within(result);
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.state.cues = [];
  fixture.state.automations = [automation('show', 'Opening'), automation('close', 'Closing')];
  fixture.state.bindings = [];
  fixture.state.isLoading = false;
  fixture.state.currentAutomationId = null;
  fixture.content.overlays = [{ id: 'overlay', name: 'Lower third' }];
  fixture.content.stages = [{ id: 'stage', name: 'Confidence' }];
  fixture.content.mediaAssets = [
    { id: 'image', name: 'Logo', type: 'image' },
    { id: 'video', name: 'Intro', type: 'video' },
    { id: 'audio', name: 'Music', type: 'audio' },
  ];
  fixture.content.timers = [{ id: 'sermon', name: 'Sermon', kind: 'countdown' }, { id: 'service', name: 'Service', kind: 'countdown-to-time' }];
  useNativeShortcuts.setState({ profile: { scenes: [{ id: 'wide', name: 'Wide', sources: [] }] } as unknown as StreamShortcutProfile });
  fixture.controls.searchValue = '';
  fixture.actions.ensureCue.mockResolvedValue({ id: 'created-cue' });
  fixture.actions.createBinding.mockResolvedValue(undefined);
  fixture.actions.deleteBinding.mockResolvedValue(undefined);
  fixture.actions.deleteAutomation.mockResolvedValue(undefined);
  fixture.actions.duplicateAutomation.mockResolvedValue(undefined);
  fixture.actions.updateAutomationFields.mockResolvedValue(undefined);
  fixture.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe('slide automation menu', () => {
  it('waits for loading and disables empty resource menus', () => {
    fixture.state.isLoading = true;
    const view = render(<SlideAutomationMenu slideId="slide" />);
    expect(group('Automation').getByRole('button', { name: 'Loading…' }).hasAttribute('disabled')).toBe(true);
    fixture.state.isLoading = false;
    fixture.state.automations = [];
    fixture.content.overlays = [];
    fixture.content.stages = [];
    fixture.content.mediaAssets = [];
    fixture.content.timers = [fixture.content.timers[1]!];
    useNativeShortcuts.setState({ profile: null });
    view.rerender(<SlideAutomationMenu slideId="slide" />);
    for (const label of ['Stage', 'Overlays', 'Image', 'Video', 'Audio', 'Start timer', 'Go to scene', 'Run automation']) {
      expect((screen.getByText(label, { selector: 'legend' }).closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    }
  });

  it('binds a shared cue to each selected slide with the chosen trigger', async () => {
    render(<SlideAutomationMenu slideIds={['first', 'second']} />);
    expect(group('When').getByRole('button', { name: 'Activate' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(group('When').getByRole('button', { name: 'Exit' }));
    await act(async () => { fireEvent.click(group('Image').getByRole('button', { name: 'Logo' })); });
    expect(fixture.actions.ensureCue).toHaveBeenCalledWith({ kind: 'mediaLayer.set', payload: { assetId: 'image' } });
    expect(fixture.actions.createBinding.mock.calls.map(([input]) => input)).toEqual([
      { triggerType: 'slide.exit', sourceId: 'first', targetType: 'cue', targetId: 'created-cue' },
      { triggerType: 'slide.exit', sourceId: 'second', targetType: 'cue', targetId: 'created-cue' },
    ]);
    fixture.actions.createBinding.mockClear();
    await act(async () => { fireEvent.click(group('Run automation').getByRole('button', { name: 'Closing' })); });
    expect(fixture.actions.createBinding).toHaveBeenCalledTimes(2);
    expect(fixture.actions.createBinding).toHaveBeenLastCalledWith({
      triggerType: 'slide.exit', sourceId: 'second', targetType: 'automation', targetId: 'close',
    });
  });

  it('creates the correct cues for each clear and available asset action', async () => {
    render(<SlideAutomationMenu slideId="slide" />);
    const cases: [string, string, string, object][] = [
      ['Clear', 'All Layers', 'layer.clearAll', {}], ['Clear', 'Stage', 'stage.clear', {}],
      ['Clear', 'Overlays', 'overlay.clearAll', {}], ['Clear', 'Image Layer', 'layer.clear', { layer: 'media' }],
      ['Clear', 'Video Layer', 'video.clear', {}], ['Clear', 'Audio', 'audio.clear', {}],
      ['Stage', 'Confidence', 'stage.set', { stageId: 'stage' }],
      ['Overlays', 'Lower third', 'overlay.activate', { overlayId: 'overlay' }],
      ['Video', 'Intro', 'video.arm', { assetId: 'video' }], ['Audio', 'Music', 'audio.arm', { assetId: 'audio' }],
      ['Start timer', 'Sermon', 'timer.start', { timerId: 'sermon' }], ['Go to scene', 'Wide', 'scene.show', { sceneId: 'wide', name: 'Wide' }],
    ];
    for (const [menu, label, kind, payload] of cases) {
      await act(async () => { fireEvent.click(group(menu).getByRole('button', { name: label })); });
      expect(fixture.actions.ensureCue).toHaveBeenLastCalledWith({ kind, payload });
      expect(fixture.actions.createBinding).toHaveBeenLastCalledWith({
        triggerType: 'slide.activate', sourceId: 'slide', targetType: 'cue', targetId: 'created-cue',
      });
    }
  });
});

describe('slide bindings', () => {
  it('shows existing bindings and routes edits to their owning editors', async () => {
    fixture.state.cues = [
      cue('stage-cue', 'stage.set', { stageId: 'stage' }),
      cue('overlay-cue', 'overlay.clear', { overlayId: 'overlay' }),
      cue('clear-cue', 'layer.clearAll', {}),
    ];
    fixture.state.bindings = [
      binding('a', 'slide.activate', 'automation', 'show'),
      binding('b', 'slide.take', 'cue', 'stage-cue'),
      binding('c', 'slide.exit', 'cue', 'overlay-cue'),
      binding('d', 'slide.activate', 'cue', 'clear-cue'),
      binding('e', 'slide.take', 'automation', 'missing'),
      binding('f', 'slide.exit', 'cue', 'missing'),
    ];
    render(<><SlideBindingsBadge slideId="slide" /><SlideBindingsMenu slideId="slide" /></>);
    const edit = (text: string) => within(screen.getByText(text).closest('fieldset')!).getByRole('button', { name: 'Edit' });
    fireEvent.click(edit('Opening'));
    expect(fixture.actions.setCurrentAutomationId).toHaveBeenCalledWith('show');
    expect(fixture.workbench).toHaveBeenLastCalledWith('automation-editor');
    fireEvent.click(edit('Set stage → Confidence · take'));
    expect(fixture.stage).toHaveBeenCalledWith('stage');
    expect(fixture.workbench).toHaveBeenLastCalledWith('stage-editor');
    fireEvent.click(edit('Clear overlay → Lower third · exit'));
    expect(fixture.overlay).toHaveBeenCalledWith('overlay');
    expect(fixture.workbench).toHaveBeenLastCalledWith('overlay-editor');
    expect(edit('Unknown automation · take').hasAttribute('disabled')).toBe(true);
    const unknown = screen.getByText('Unknown automation · take', { selector: 'span' }).closest('fieldset')!;
    await act(async () => { fireEvent.click(within(unknown).getByRole('button', { name: 'Remove' })); });
    expect(fixture.actions.deleteBinding).toHaveBeenCalledWith('e');
    const clear = screen.getByText('Clear all layers').closest('fieldset')!;
    expect(within(clear).getByRole('button', { name: 'Edit' }).hasAttribute('disabled')).toBe(true);
  });

  it('removes cue bindings and ignores incomplete editor targets', async () => {
    fixture.state.cues = [
      cue('stage', 'stage.set', {}),
      cue('overlay', 'overlay.activate', {}),
      cue('missing', 'layer.clearAll', {}),
    ];
    fixture.state.bindings = [
      binding('a', 'slide.activate', 'cue', 'stage'),
      binding('b', 'slide.take', 'cue', 'overlay'),
      binding('c', 'slide.exit', 'cue', 'missing'),
    ];
    render(<SlideBindingsMenu slideId="slide" />);
    const stage = screen.getByText('Set stage').closest('fieldset')!;
    const overlay = screen.getByText('Activate overlay · take').closest('fieldset')!;
    fireEvent.click(within(stage).getByRole('button', { name: 'Edit' }));
    fireEvent.click(within(overlay).getByRole('button', { name: 'Edit' }));
    expect(fixture.workbench).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(stage).getByRole('button', { name: 'Remove' })); });
    expect(fixture.actions.deleteBinding).toHaveBeenCalledWith('a');
  });

  it('renders nothing when no slide bindings exist and selects cue icons by media type', () => {
    const view = render(<><SlideBindingsBadge slideId="none" /><SlideBindingsMenu slideId="none" /></>);
    expect(view.container.innerHTML).toBe('');
    const media = cue('media', 'mediaLayer.set', { assetId: 'video' });
    view.rerender(<CueIcon cue={media} mediaAssets={[{ id: 'video', type: 'video' }]} />);
    const videoIcon = view.container.innerHTML;
    view.rerender(<CueIcon cue={media} mediaAssets={[{ id: 'video', type: 'image' }]} />);
    expect(view.container.innerHTML).not.toBe(videoIcon);
    for (const kind of ['overlay.activate', 'stage.set', 'audio.arm', 'video.arm', 'flow.lifecycle', 'overlay.clear', 'overlay.clearAll', 'stage.clear', 'video.clear', 'audio.clear', 'layer.clear', 'layer.clearAll'] as const) {
      view.rerender(<CueIcon cue={cue('test', kind, {})} mediaAssets={[]} />);
      expect(view.container.querySelector('svg')).toBeTruthy();
    }
    view.rerender(<AutomationIcon />);
    expect(view.container.querySelector('svg')).toBeTruthy();
  });
});

describe('automation bin', () => {
  it('selects, opens, duplicates and toggles startup for a card', async () => {
    fixture.state.bindings = [{ ...binding('startup', 'app.startup', 'automation', 'show'), sourceId: null }];
    render(<AutomationBinPanel />);
    const opening = screen.getByRole('button', { name: /Opening/ });
    fireEvent.click(opening);
    expect(fixture.actions.setCurrentAutomationId).toHaveBeenCalledWith('show');
    fireEvent.doubleClick(opening);
    expect(fixture.workbench).toHaveBeenCalledWith('automation-editor');
    fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate' })[0]);
    expect(fixture.actions.duplicateAutomation).toHaveBeenCalledWith('show');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Run on startup' })[0]); });
    expect(fixture.actions.deleteBinding).toHaveBeenCalledWith('startup');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Run on startup' })[1]); });
    expect(fixture.actions.createBinding).toHaveBeenCalledWith({
      triggerType: 'app.startup', sourceId: null, targetType: 'automation', targetId: 'close',
    });
  });

  it('renames from the menu, opens only on unmodified double-click, and targets the context card', async () => {
    render(<AutomationBinPanel />);
    const opening = screen.getByRole('button', { name: /Opening/ });
    const closing = screen.getByRole('button', { name: /Closing/ });
    fireEvent.doubleClick(opening, { ctrlKey: true });
    expect(fixture.workbench).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    expect(fixture.actions.setCurrentAutomationId).toHaveBeenCalledWith('show');
    expect(fixture.workbench).toHaveBeenCalledWith('automation-editor');
    fixture.actions.setCurrentAutomationId.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]);
    const input = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: '  Welcome  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(fixture.actions.updateAutomationFields).toHaveBeenCalledWith('show', { name: 'Welcome' });
    fireEvent.click(opening, { shiftKey: true });
    expect(fixture.actions.setCurrentAutomationId).not.toHaveBeenCalled();
    fireEvent.contextMenu(closing);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]); });
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete "Closing"?' }));
    expect(fixture.actions.deleteAutomation).toHaveBeenCalledWith('close');
  });

  it('targets cards through keyboard and touch before acting on the selection', async () => {
    render(<AutomationBinPanel />);
    const opening = screen.getByRole('button', { name: /Opening/ });
    const closing = screen.getByRole('button', { name: /Closing/ });
    fireEvent.click(opening, { metaKey: true });
    fireEvent.click(closing, { metaKey: true });
    expect(fixture.actions.setCurrentAutomationId).not.toHaveBeenCalled();
    fireEvent.keyDown(closing.parentElement!, { key: 'F10', shiftKey: true });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate' })[1]); });
    expect(fixture.actions.duplicateAutomation.mock.calls.map(([id]) => id)).toEqual(['show', 'close']);
    fireEvent.keyDown(closing.parentElement!, { key: 'Escape' });
    fireEvent.touchStart(opening.parentElement!);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]); });
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete "Opening"?' }));
  });

  it('handles keyboard deletion on the card without deleting from the name field', async () => {
    const view = render(<AutomationBinPanel />);
    const opening = screen.getByRole('button', { name: /Opening/ });
    const trigger = opening.parentElement!;
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Backspace' });
    expect(fixture.confirm).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
    fixture.actions.deleteAutomation.mockRejectedValueOnce(new Error('already deleted'));
    await act(async () => { fireEvent.keyDown(trigger, { key: 'Delete' }); });
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete "Opening"?' }));
    expect(fixture.actions.deleteAutomation).toHaveBeenCalledWith('show');
    view.unmount();
  });

  it('confirms multi-selection deletion and handles a cancelled confirmation', async () => {
    const view = render(<AutomationBinPanel />);
    fireEvent.keyDown(view.container.querySelector('[data-shortcuts-scope]')!, { key: 'a', ctrlKey: true });
    fixture.confirm.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]); });
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete 2 automations?' }));
    expect(fixture.actions.deleteAutomation).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]); });
    expect(fixture.actions.deleteAutomation.mock.calls.map(([id]) => id)).toEqual(['show', 'close']);
  });

  it('filters by description, renames, runs, and absorbs reported mutation failures', async () => {
    fixture.state.automations[1].description = 'Evening';
    fixture.controls.searchValue = 'evening';
    fixture.actions.updateAutomationFields.mockRejectedValueOnce(new Error('missing'));
    fixture.actions.deleteAutomation.mockRejectedValueOnce(new Error('missing'));
    render(<AutomationBinPanel />);
    expect(screen.queryByText('Opening')).toBeNull();
    fireEvent.doubleClick(screen.getByText('Closing'));
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(field);
    expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe('Closing');
    fireEvent.change(field, { target: { value: 'New name' } });
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
    expect(fixture.actions.updateAutomationFields).toHaveBeenCalledWith('close', { name: 'New name' });
    fireEvent.click(screen.getByRole('button', { name: /Run now/ }));
    expect(fixture.actions.runAutomation).toHaveBeenCalledWith('close');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    expect(fixture.actions.deleteAutomation).toHaveBeenCalledWith('close');
  });
});
