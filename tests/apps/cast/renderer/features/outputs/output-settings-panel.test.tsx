import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfirmProvider } from '@lumacast/ui';

const mocks = vi.hoisted(() => ({
  outputState: { audience: false, stage: false, 'aux-1': false, 'aux-2': false } as Record<string, boolean>,
  setOutputEnabled: vi.fn(),
  updateOutputConfig: vi.fn(),
  setSettingsTab: vi.fn(),
  setWorkbenchMode: vi.fn(),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setSettingsTab: mocks.setSettingsTab, setWorkbenchMode: mocks.setWorkbenchMode } }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({
    state: { outputState: mocks.outputState, outputConfigs: Object.fromEntries(Object.keys(mocks.outputState).map((name) => [name, { senderName: `LumaCast ${name}`, withAlpha: false }])) },
    actions: { setOutputEnabled: mocks.setOutputEnabled, updateOutputConfig: mocks.updateOutputConfig },
  }),
  useNdiOutputStatus: () => Object.fromEntries(Object.entries(mocks.outputState).map(([name, on]) => [name, { kind: on ? 'ready' : 'off' }])),
}));
const { DEFAULT_OUTPUT_CHANNELS, useOutputChannelsStore } = await import('../../../../../../apps/cast/renderer/contexts/output-channels');
const { OutputSettingsPanel } = await import('../../../../../../apps/cast/renderer/features/outputs/output-settings-panel');
const { OutputToggles } = await import('../../../../../../apps/cast/renderer/features/outputs/output-toggles');

beforeEach(() => {
  vi.clearAllMocks();
  useOutputChannelsStore.setState({
    channels: DEFAULT_OUTPUT_CHANNELS, activeIds: new Set(), reports: {},
    displays: [{ id: '1', name: 'Built-in', width: 3024, height: 1964, hostsWorkbench: true }, { id: '5', name: 'Projector', width: 1920, height: 1080, hostsWorkbench: false }],
  });
});
afterEach(cleanup);

const openPanel = () => render(<ConfirmProvider><OutputSettingsPanel /></ConfirmProvider>);
const card = (name: string) => within(screen.getByRole('group', { name }));
async function choose(scope: ReturnType<typeof card>, field: string, option: string | RegExp) {
  const trigger = scope.getByRole('combobox', { name: field });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(item, { pointerType: 'mouse', button: 0 });
  fireEvent.pointerUp(item, { pointerType: 'mouse', button: 0 });
  fireEvent.click(item);
}

async function openMenu(scope: ReturnType<typeof card>, name: string) {
  fireEvent.click(scope.getByRole('button', { name: `More for ${name}` }));
  return within(await screen.findByRole('menu', { name: `More for ${name}` }));
}

describe('OutputSettingsPanel', () => {
  it('shows what each built-in output carries and where it goes, and keeps them', async () => {
    openPanel();
    expect(card('Audience').getByRole('combobox', { name: 'Input' })).toHaveTextContent('Show – Program');
    expect(card('Stage').getByRole('combobox', { name: 'Input' })).toHaveTextContent('Show – Stage');
    expect(card('Audience').getByRole('combobox', { name: 'Send to' })).toHaveTextContent('NDI');
    expect(card('Audience').queryByText('Off')).toBeNull();
    const menu = await openMenu(card('Audience'), 'Audience');
    expect(menu.queryByRole('menuitem', { name: 'Remove' })).toBeNull();
  });

  it('adds an output with its name ready to type, and sends it to a display', async () => {
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add output' }));
    const name = card('Output 3').getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(card('Output 3').getByRole('combobox', { name: 'Send to' })).toHaveTextContent('Choose a display');
    await choose(card('Output 3'), 'Send to', 'Projector · 1920 × 1080');
    await waitFor(() => expect(useOutputChannelsStore.getState().channels[2]!.destination).toEqual({ kind: 'display', displayId: '5', displayName: 'Projector' }));
    expect(card('Output 3').getByRole('combobox', { name: 'Send to' }).textContent).toBe('Projector');
    fireEvent.click(card('Output 3').getByRole('switch', { name: 'Output 3 on' }));
    expect(useOutputChannelsStore.getState().activeIds.size).toBe(1);
  });

  it('says what is wrong beside the name, to the keyboard and to a screen reader', () => {
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add output' }));
    expect(card('Output 3').getByRole('status')).toBeEmptyDOMElement();
    fireEvent.click(card('Output 3').getByRole('switch', { name: 'Output 3 on' }));
    // Reported by whatever draws the output, which this screen does not mount.
    act(() => useOutputChannelsStore.getState().report(useOutputChannelsStore.getState().channels[2]!.id, { kind: 'unavailable', message: 'No display is chosen.' }));
    expect(card('Output 3').getByRole('button', { name: 'No display is chosen.' })).toBeEnabled();
    expect(card('Output 3').getByRole('status')).toHaveTextContent('No display is chosen.');
    expect(card('Output 3').getByText('Unavailable')).toBeVisible();
  });

  it('keeps the name of a display that is unplugged, and warns when LumaCast is on the one chosen', () => {
    const [audience, stage] = DEFAULT_OUTPUT_CHANNELS;
    useOutputChannelsStore.setState({ channels: [
      { ...audience!, destination: { kind: 'display', displayId: '9', displayName: 'Lobby TV' } },
      { ...stage!, destination: { kind: 'display', displayId: '1', displayName: 'Built-in' } },
    ] });
    openPanel();
    expect(card('Audience').getByRole('combobox', { name: 'Send to' })).toHaveTextContent('Lobby TV');
    expect(card('Audience').queryByRole('button', { name: /LumaCast is on this display/ })).toBeNull();
    expect(card('Stage').getByRole('button', { name: /LumaCast is on this display/ })).toBeVisible();
  });

  it('offers layers only for Program, hides the one that is unticked, and leaves the menu open', async () => {
    openPanel();
    const stageMenu = await openMenu(card('Stage'), 'Stage');
    expect(stageMenu.queryByRole('menuitem', { name: 'Shows' })).toBeNull();
    // Not toBeVisible: a menu stays see-through until it is measured, which jsdom cannot do.
    expect(stageMenu.getByRole('menuitem', { name: 'Remove' })).toBeInTheDocument();
    cleanup();

    openPanel();
    const menu = await openMenu(card('Audience'), 'Audience');
    expect(menu.queryByRole('menuitem', { name: 'Remove' })).toBeNull();
    fireEvent.click(menu.getByRole('menuitem', { name: 'Shows' }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Overlays' }));
    expect(useOutputChannelsStore.getState().channels[0]!.hiddenLayers).toEqual(['overlays']);
    expect(screen.getByRole('menuitemcheckbox', { name: 'Overlays' })).not.toBeChecked();
    expect(within(document.querySelector<HTMLElement>('[data-output="audience"]')!).getByLabelText('Overlays are hidden.')).toBeInTheDocument();
  });

  it('renames in place, and puts back an empty name', () => {
    openPanel();
    const rename = (from: string, to: string) => {
      fireEvent.doubleClick(card(from).getByText(from));
      const field = card(from).getByRole('textbox', { name: 'Name' });
      fireEvent.change(field, { target: { value: to } });
      fireEvent.blur(field);
    };
    rename('Audience', '  ');
    expect(useOutputChannelsStore.getState().channels[0]!.name).toBe('Audience');
    rename('Audience', 'Main hall');
    expect(useOutputChannelsStore.getState().channels[0]!.name).toBe('Main hall');
  });

  it('saves the NDI name from its dialog', async () => {
    openPanel();
    const menu = await openMenu(card('Audience'), 'Audience');
    fireEvent.click(menu.getByRole('menuitem', { name: 'NDI name…' }));
    const field = await screen.findByRole('textbox', { name: 'NDI name' });
    expect(field).toHaveValue('LumaCast audience');
    fireEvent.change(field, { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(field, { target: { value: 'Hall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mocks.updateOutputConfig).toHaveBeenCalledWith('audience', { senderName: 'Hall' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks before removing an output that is on', async () => {
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add output' }));
    fireEvent.keyDown(card('Output 3').getByRole('textbox', { name: 'Name' }), { key: 'Enter' });
    fireEvent.click(card('Output 3').getByRole('switch', { name: 'Output 3 on' }));
    const menu = await openMenu(card('Output 3'), 'Output 3');
    fireEvent.click(menu.getByRole('menuitem', { name: 'Remove' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(useOutputChannelsStore.getState().channels).toHaveLength(3);
    fireEvent.click(dialog.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(useOutputChannelsStore.getState().channels).toHaveLength(2));
  });
});

describe('OutputToggles', () => {
  const extra = (id: string) => ({ ...DEFAULT_OUTPUT_CHANNELS[0]!, id, name: id, destination: { kind: 'display', displayId: '5', displayName: 'Projector' } as const });
  const openOutputs = async () => {
    render(<ConfirmProvider><OutputToggles /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Outputs' }));
    return within(await screen.findByRole('region', { name: 'Outputs' }));
  };

  it('shows only the first output as a button and every output in the panel', async () => {
    useOutputChannelsStore.setState({ channels: [...DEFAULT_OUTPUT_CHANNELS, extra('Lobby'), extra('Foyer')] });
    const panel = await openOutputs();
    expect(screen.getAllByRole('button', { pressed: false }).map((button) => button.textContent)).toEqual(['Audience']);
    expect(panel.getAllByRole('switch').map((item) => item.getAttribute('aria-label'))).toEqual(['Audience on', 'Stage on', 'Lobby on', 'Foyer on']);
    const foyer = within(panel.getByRole('group', { name: 'Foyer' }));
    expect(foyer.getByRole('combobox', { name: 'Input' })).toHaveTextContent('Show – Program');
    expect(foyer.getByRole('combobox', { name: 'Send to' })).toHaveTextContent('Projector');

    fireEvent.click(panel.getByRole('switch', { name: 'Foyer on' }));
    expect([...useOutputChannelsStore.getState().activeIds]).toEqual(['Foyer']);
    expect(screen.getByRole('button', { name: 'Outputs' }).title).toContain('Foyer');
  });

  it('changes an output without leaving the screen', async () => {
    const panel = await openOutputs();
    fireEvent.doubleClick(panel.getByText('Stage'));
    const name = panel.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Band' } });
    fireEvent.blur(name);
    expect(useOutputChannelsStore.getState().channels[1]!.name).toBe('Band');
    expect(mocks.setWorkbenchMode).not.toHaveBeenCalled();
  });

  it('opens the name of a new output for typing, and the Outputs settings page', async () => {
    const panel = await openOutputs();
    fireEvent.click(panel.getByRole('button', { name: 'Add output' }));
    expect(await panel.findByRole('textbox', { name: 'Name' })).toHaveValue('Output 3');
    fireEvent.click(panel.getByRole('button', { name: 'Open Settings' }));
    expect(mocks.setSettingsTab).toHaveBeenCalledWith('output');
    expect(mocks.setWorkbenchMode).toHaveBeenCalledWith('settings');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Outputs' })).toBeNull());
  });
});
