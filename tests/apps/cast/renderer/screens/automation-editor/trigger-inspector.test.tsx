import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationInspector } from '../../../../../../apps/cast/renderer/screens/automation-editor/automation-inspector';
import { TriggerInspector } from '../../../../../../apps/cast/renderer/screens/automation-editor/trigger-inspector';
import { chooseOption } from './choose-option';

interface Binding { id: string; triggerType: string; sourceId: string | null; targetType: 'automation'; targetId: string }

const mocks = vi.hoisted(() => ({
  bindings: [] as unknown[],
  openItem: null as null | { type: string; id: string },
  select: vi.fn(),
  createBinding: vi.fn(),
  deleteBinding: vi.fn(),
  updateAutomationFields: vi.fn(),
}));

vi.mock('../../../../../../apps/cast/renderer/screens/automation-editor/screen-context', () => ({
  useAutomationEditorScreen: () => ({
    state: {
      currentAutomation: { id: 'automation', scopeLevel: 'global', onScopeExit: 'none', loopEnabled: false, loopCount: null },
      pendingName: 'Start of message',
      pendingDescription: '',
    },
    actions: { select: mocks.select, updateAutomationName: vi.fn(), updateAutomationDescription: vi.fn() },
  }),
}));
vi.mock('@renderer/features/automation', async () => ({
  ...await import('@renderer/features/automation/flow-layout'),
  ...await import('@renderer/features/automation/cue-icons'),
  useAutomation: () => ({
    actions: {
      getBindingsForAutomation: () => mocks.bindings,
      createBinding: mocks.createBinding,
      deleteBinding: mocks.deleteBinding,
      updateAutomationFields: mocks.updateAutomationFields,
    },
  }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    presentations: [{ id: 'built', title: 'Built to Last' }],
    lyrics: [{ id: 'song', title: 'Amazing' }],
    slidesForItemRef: (ref: { id: string }) => (ref.id === 'built' ? [{ id: 'built-1' }, { id: 'built-2' }] : [{ id: 'song-1' }]),
  }),
}));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigationState: () => ({ currentItemRef: mocks.openItem }) }));

const binding = (id: string, triggerType: string, sourceId: string | null): Binding => ({ id, triggerType, sourceId, targetType: 'automation', targetId: 'automation' });
const addButton = () => screen.getByRole('button', { name: 'Add trigger' });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bindings = [];
  mocks.openItem = { type: 'presentation', id: 'built' };
  mocks.createBinding.mockResolvedValue(undefined);
  mocks.deleteBinding.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('TriggerInspector', () => {
  it('says nothing starts the automation yet, and still offers to add a trigger', () => {
    render(<TriggerInspector />);
    expect(within(screen.getByRole('group', { name: 'Triggered by' })).getByText('Nothing starts this yet. You can still run it yourself.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove trigger' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Add a trigger' })).toBeInTheDocument();
  });

  it('lists what starts it, with where and when, and removes one', () => {
    mocks.bindings = [binding('one', 'slide.take', 'built-1'), binding('two', 'slide.exit', 'song-1'), binding('three', 'app.startup', null)];
    render(<TriggerInspector />);

    const list = screen.getByRole('group', { name: 'Triggered by' });
    expect(within(list).getByText('Built to Last · Slide 1')).toBeInTheDocument();
    expect(within(list).getByText('Take')).toBeInTheDocument();
    expect(within(list).getByText('Amazing · Slide 1')).toBeInTheDocument();
    expect(within(list).getByText('Exit')).toBeInTheDocument();
    expect(within(list).getByText('App')).toBeInTheDocument();
    expect(within(list).getByText('Startup')).toBeInTheDocument();

    fireEvent.click(within(list).getAllByRole('button', { name: 'Remove trigger' })[1]);
    expect(mocks.deleteBinding).toHaveBeenCalledWith('two');
  });

  it('starts from a slide going live in the item that is open in Show', async () => {
    render(<TriggerInspector />);
    expect(screen.getByRole('combobox', { name: 'When' })).toHaveTextContent('Slide is activated');
    expect(screen.getByRole('combobox', { name: 'Item' })).toHaveTextContent('Built to Last');
    expect(screen.getByRole('combobox', { name: 'Slide' })).toHaveTextContent('Slide 1');

    fireEvent.click(addButton());

    await waitFor(() => expect(mocks.createBinding).toHaveBeenCalledWith({ triggerType: 'slide.activate', sourceId: 'built-1', targetType: 'automation', targetId: 'automation' }));
  });

  it('asks for an item when none is open, and waits for one', async () => {
    mocks.openItem = null;
    render(<TriggerInspector />);
    expect(screen.getByRole('combobox', { name: 'Item' })).toHaveTextContent('Choose an item');
    expect(addButton()).toBeDisabled();

    await chooseOption('Item', 'Amazing');

    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    await waitFor(() => expect(mocks.createBinding).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'song-1' })));
  });

  it('takes another slide and another moment', async () => {
    render(<TriggerInspector />);
    await chooseOption('Slide', 'Slide 2');
    await chooseOption('When', 'Slide is exited');

    fireEvent.click(addButton());

    await waitFor(() => expect(mocks.createBinding).toHaveBeenCalledWith({ triggerType: 'slide.exit', sourceId: 'built-2', targetType: 'automation', targetId: 'automation' }));
  });

  it('needs no item or slide for startup', async () => {
    render(<TriggerInspector />);
    await chooseOption('When', 'LumaCast starts');
    expect(screen.queryByRole('combobox', { name: 'Item' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Slide' })).toBeNull();

    fireEvent.click(addButton());

    await waitFor(() => expect(mocks.createBinding).toHaveBeenCalledWith({ triggerType: 'app.startup', sourceId: null, targetType: 'automation', targetId: 'automation' }));
  });

  it('cannot add a trigger that is already there', async () => {
    mocks.bindings = [binding('one', 'slide.activate', 'built-1')];
    render(<TriggerInspector />);
    expect(addButton()).toBeDisabled();

    await chooseOption('Slide', 'Slide 2');
    expect(addButton()).toBeEnabled();

    await chooseOption('Slide', 'Slide 1');
    await chooseOption('When', 'Slide is taken');
    expect(addButton()).toBeEnabled();
  });

  it('cannot add startup twice', async () => {
    mocks.bindings = [binding('one', 'app.startup', null)];
    render(<TriggerInspector />);
    await chooseOption('When', 'LumaCast starts');
    expect(addButton()).toBeDisabled();
  });

  it('absorbs a rejected add', async () => {
    mocks.createBinding.mockRejectedValue(new Error('gone'));
    render(<TriggerInspector />);
    fireEvent.click(addButton());
    await waitFor(() => expect(mocks.createBinding).toHaveBeenCalled());
    await Promise.resolve();
  });
});

describe('AutomationInspector triggers', () => {
  it('ends with what starts the automation', () => {
    mocks.bindings = [binding('one', 'slide.activate', 'built-2')];
    render(<AutomationInspector />);
    const list = screen.getByRole('group', { name: 'Triggered by' });
    expect(within(list).getByText('Built to Last · Slide 2')).toBeInTheDocument();
    expect(within(list).getByText('Activate')).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: 'Add trigger' })).toBeNull();
  });

  it('opens the trigger when there is nothing yet and a trigger is asked for', () => {
    render(<AutomationInspector />);
    const list = screen.getByRole('group', { name: 'Triggered by' });
    fireEvent.click(within(list).getByRole('button', { name: 'Add trigger' }));
    expect(mocks.select).toHaveBeenCalledWith({ kind: 'trigger' });
  });
});
