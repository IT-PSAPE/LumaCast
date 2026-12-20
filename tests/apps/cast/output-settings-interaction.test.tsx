// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { ConfirmProvider } from '@lumacast/ui';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTPUT_CHANNELS, type OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import { OutputSettingsPanel } from '../../../apps/cast/renderer/features/outputs/output-settings-panel';
import { OutputToggles } from '../../../apps/cast/renderer/features/outputs/output-toggles';

const bridge = vi.hoisted(() => ({
  states: { audience: false, stage: false, 'aux-1': false, 'aux-2': false } as Record<string, boolean>,
  config: null as ReturnType<typeof createDefaultNdiOutputConfigs> | null,
  update: vi.fn(), tab: vi.fn(), mode: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({ ndiOutputState: bridge.states, setNdiOutputEnabled: async (name: string, enabled: boolean) => { bridge.states[name] = enabled; } }) },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdiOutputStatus: () => Object.fromEntries(Object.entries(bridge.states).map(([name, enabled]) => [name, { kind: enabled ? 'ready' : 'off' }])),
  useNdi: () => ({ state: { outputConfigs: bridge.config }, actions: { updateOutputConfig: bridge.update } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setSettingsTab: bridge.tab, setWorkbenchMode: bridge.mode } }),
}));

const screen: OutputChannel = {
  id: 'screen', name: 'Projector', input: 'show-program', hiddenLayers: ['slide'],
  destination: { kind: 'display', displayId: 'projector', displayName: 'Projector' }, autoStart: false,
};
const store = () => useOutputChannelsStore.getState();
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  bridge.states = { audience: false, stage: false, 'aux-1': false, 'aux-2': false };
  bridge.config = createDefaultNdiOutputConfigs();
  vi.clearAllMocks();
  useOutputChannelsStore.setState({
    channels: [...DEFAULT_OUTPUT_CHANNELS, screen], activeIds: new Set(), reports: {},
    displays: [{ id: 'projector', name: 'Projector', width: 1920, height: 1080, hostsWorkbench: true }],
  });
});
afterEach(cleanup);

describe('output controls', () => {
  it('renames a newly added output and applies switch and route changes', async () => {
    const view = render(<ConfirmProvider><OutputSettingsPanel /></ConfirmProvider>);
    fireEvent.click(view.getByRole('button', { name: 'Add output' }));
    const input = await view.findByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: ' Balcony ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const card = view.getByRole('group', { name: 'Balcony' });
    fireEvent.click(within(card).getByRole('switch', { name: 'Balcony on' }));
    expect(card.getAttribute('data-output-status')).toBe('ready');
    fireEvent.click(within(card).getByRole('combobox', { name: 'Send to' }));
    fireEvent.click(await view.findByRole('option', { name: /Projector/ }));
    expect(store().channels.find(({ name }) => name === 'Balcony')?.destination).toEqual({ kind: 'display', displayId: 'projector', displayName: 'Projector' });
    fireEvent.click(within(card).getByRole('switch', { name: 'Balcony on' }));
    expect(store().activeIds.size).toBe(0);
  }, 30000);

  it('edits NDI names and transparency and confirms removal of an active output', async () => {
    const view = render(<ConfirmProvider><OutputSettingsPanel /></ConfirmProvider>);
    const audience = view.getByRole('group', { name: 'Audience' });
    fireEvent.click(within(audience).getByRole('button', { name: 'More for Audience' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'NDI name…' }));
    const name = await view.findByRole('textbox', { name: 'NDI name' });
    fireEvent.change(name, { target: { value: '  Hall  ' } });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    expect(bridge.update).toHaveBeenCalledWith('audience', { senderName: 'Hall' });
    fireEvent.click(within(audience).getByRole('button', { name: 'More for Audience' }));
    fireEvent.click(await view.findByRole('menuitemcheckbox', { name: 'Transparent background' }));
    expect(bridge.update).toHaveBeenCalledWith('audience', { withAlpha: !bridge.config!.audience.withAlpha });

    const projector = view.getByRole('group', { name: 'Projector' });
    fireEvent.click(within(projector).getByRole('switch'));
    fireEvent.click(within(projector).getByRole('button', { name: 'More for Projector' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'Remove' }));
    const confirmation = await view.findByRole('alertdialog');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
    expect(store().channels.some(({ id }) => id === 'screen')).toBe(true);
    fireEvent.click(within(projector).getByRole('button', { name: 'More for Projector' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'Remove' }));
    fireEvent.click(within(await view.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(store().channels.some(({ id }) => id === 'screen')).toBe(false));
    expect(store().activeIds.has('screen')).toBe(false);
  }, 30000);

  it('selects a Show NDI frame rate and identifies the current rate', async () => {
    bridge.config!.audience.frameRate = 60;
    const view = render(<ConfirmProvider><OutputSettingsPanel /></ConfirmProvider>);
    const audience = view.getByRole('group', { name: 'Audience' });
    fireEvent.click(within(audience).getByRole('button', { name: 'More for Audience' }));
    const rate = await view.findByRole('menuitem', { name: 'Frame rate' });
    fireEvent.keyDown(rate, { key: 'ArrowRight' });
    expect((await view.findByRole('menuitemcheckbox', { name: '60 fps' })).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(await view.findByRole('menuitemcheckbox', { name: '120 fps' }));
    expect(bridge.update).toHaveBeenCalledWith('audience', { frameRate: 120 });
  }, 30000);

  it('opens the toolbar panel and routes to output settings', async () => {
    const view = render(<ConfirmProvider><OutputToggles /></ConfirmProvider>);
    const audience = view.getByRole('button', { name: 'Audience' });
    const parentKey = vi.fn();
    window.addEventListener('keydown', parentKey);
    fireEvent.keyDown(audience, { key: 'Enter' });
    expect(parentKey).not.toHaveBeenCalled();
    window.removeEventListener('keydown', parentKey);
    fireEvent.click(audience);
    await waitFor(() => expect(bridge.states.audience).toBe(true));
    fireEvent.click(view.getByRole('button', { name: 'Outputs' }));
    expect(await view.findByRole('group', { name: 'Projector' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Open Settings' }));
    expect(bridge.tab).toHaveBeenCalledWith('output');
    expect(bridge.mode).toHaveBeenCalledWith('settings');
  }, 30000);

  it('exposes hidden layers and applies output menu preferences immediately', async () => {
    const view = render(<ConfirmProvider><OutputSettingsPanel /></ConfirmProvider>);
    const projector = view.getByRole('group', { name: 'Projector' });
    expect(within(projector).getByRole('button', { name: 'Slide is hidden.' })).toBeTruthy();
    expect(within(projector).getByRole('button', { name: /LumaCast is on this display/ })).toBeTruthy();
    fireEvent.click(within(projector).getByRole('button', { name: 'More for Projector' }));
    const shows = await view.findByRole('menuitem', { name: 'Shows' });
    fireEvent.keyDown(shows, { key: 'ArrowRight' });
    const slide = await view.findByRole('menuitemcheckbox', { name: 'Slide' });
    expect(slide.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(slide);
    expect(store().channels.find(({ id }) => id === 'screen')?.hiddenLayers).toEqual([]);
    fireEvent.keyDown(slide, { key: 'Escape' });
    const start = await view.findByRole('menuitemcheckbox', { name: 'Turn on when LumaCast opens' });
    fireEvent.click(start);
    expect(store().channels.find(({ id }) => id === 'screen')?.autoStart).toBe(true);
  }, 30000);

  it('announces unavailable outputs and renames them from the toolbar panel', async () => {
    const view = render(<ConfirmProvider><OutputToggles /></ConfirmProvider>);
    act(() => { store().setActive('screen', true); store().report('screen', { kind: 'unavailable', message: 'Projector disconnected' }); });
    const trigger = view.getByRole('button', { name: 'Outputs' });
    expect(trigger.getAttribute('title')).toContain('Projector unavailable');
    fireEvent.click(trigger);
    const projector = await view.findByRole('group', { name: 'Projector' });
    expect(within(projector).getByRole('status').textContent).toBe('Projector disconnected');
    fireEvent.click(within(projector).getByRole('button', { name: 'More for Projector' }));
    fireEvent.click(await view.findByRole('menuitem', { name: 'Rename' }));
    const name = await view.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: ' Balcony ' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(store().channels.find(({ id }) => id === 'screen')?.name).toBe('Balcony');
    fireEvent.click(view.getByRole('button', { name: 'Add output' }));
    expect(await view.findByRole('textbox', { name: 'Name' })).toBeTruthy();
  }, 30000);
});
