// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timer } from '@lumacast/composition';
import { ConfirmProvider } from '@lumacast/ui';
import { BinControlsProvider } from '@renderer/components/controls/bin-controls';
import { TimersPanel } from '../../../apps/cast/renderer/features/playback/timers-panel';
import { formatDurationInput, parseDurationSeconds } from '../../../apps/cast/renderer/features/playback/timer-duration-input';

const fixture = vi.hoisted(() => ({
  timers: [] as Timer[],
  runStates: {} as Record<string, { status: string }>,
  readings: {} as Record<string, { text: string; phase: string; color: string | null }>,
  createTimer: vi.fn(async () => null), updateTimer: vi.fn(async (_id: string, _patch: Partial<Timer>) => {}),
  deleteTimer: vi.fn(async (_id: string) => {}), duplicateTimer: vi.fn(async (_id: string) => null),
  toggle: vi.fn(), reset: vi.fn(), pauseAll: vi.fn(), resetAll: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({ useTimers: () => fixture }));

const timer: Timer = {
  id: 'count', name: 'Countdown', kind: 'countdown', durationSeconds: 300, targetTime: null,
  elapsedStartSeconds: 10, elapsedEndSeconds: 60, allowOverrun: false, format: 'mm:ss',
  thresholds: [{ id: 'threshold', atSeconds: 30, color: '#ffcc00' }], order: 0, createdAt: '', updatedAt: '',
};
const elapsed: Timer = { ...timer, id: 'elapsed', name: 'Elapsed', kind: 'elapsed', thresholds: [] };
const clock: Timer = { ...timer, id: 'clock', name: 'Clock', kind: 'countdown-to-time', targetTime: '10:00:00', thresholds: [] };

class Observer { observe() {} unobserve() {} disconnect() {} }

beforeEach(() => {
  vi.clearAllMocks();
  fixture.timers = [timer, elapsed, clock];
  fixture.runStates = {};
  fixture.readings = { count: { text: '05:00', phase: 'idle', color: null } };
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
  vi.restoreAllMocks();
});

function Panel({ search = '' }: { search?: string }) {
  return <ConfirmProvider><BinControlsProvider searchValue={search} onSearchChange={() => {}}
    viewMode="list" onViewModeChange={() => {}} grid={null}>
    <TimersPanel />
  </BinControlsProvider></ConfirmProvider>;
}
function group(name: string) { return screen.getByRole('group', { name }); }
function expand(name: string) {
  fireEvent.click(within(group(name)).getByRole('button', { name: 'Toggle timer settings' }));
}
function inputChange(label: string, value: string, key?: string) {
  const input = screen.getByRole('textbox', { name: label });
  fireEvent.change(input, { target: { value } });
  if (key) fireEvent.keyDown(input, { key });
  else fireEvent.blur(input);
  return input;
}

describe('duration inputs', () => {
  it('parses user-entered minutes and time fields and formats safe round trips', () => {
    expect(['5', ' 2 : 03 ', '1:02:03', '0', '', '1:', '1:2:3:4', '-1', '1.5', 'abc'].map(parseDurationSeconds))
      .toEqual([300, 123, 3723, 0, null, null, null, null, null, null]);
    expect(parseDurationSeconds('9'.repeat(400))).toBeNull();
    expect([0, 59.9, 60, 3599, 3600, 3723, -5, NaN, Infinity].map(formatDurationInput))
      .toEqual(['0:00', '0:59', '1:00', '59:59', '1:00:00', '1:02:03', '0:00', '0:00', '0:00']);
    for (const seconds of [0, 59, 60, 3599, 3600, 3723]) {
      expect(parseDurationSeconds(formatDurationInput(seconds))).toBe(seconds);
    }
  });

  it('commits duration on blur or Enter, restores invalid and cancelled drafts', () => {
    fixture.timers = [timer];
    render(<Panel />);
    expand('Countdown');
    const duration = inputChange('Duration', '1:02:03', 'Enter');
    expect(fixture.updateTimer).toHaveBeenCalledWith('count', { durationSeconds: 3723 });
    expect((duration as HTMLInputElement).value).toBe('1:02:03');
    inputChange('Duration', 'bad');
    expect((duration as HTMLInputElement).value).toBe('5:00');
    inputChange('Duration', '7', 'Escape');
    expect((duration as HTMLInputElement).value).toBe('5:00');
    inputChange('Duration', '5:00');
    expect(fixture.updateTimer).toHaveBeenCalledTimes(1);
    inputChange('Duration', '2');
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('count', { durationSeconds: 120 });
  }, 30000);

  it('edits elapsed limits and target time, including clearing and cancellation', () => {
    fixture.timers = [elapsed, clock];
    render(<Panel />);
    expand('Elapsed');
    inputChange('Start', '1:05', 'Enter');
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('elapsed', { elapsedStartSeconds: 65 });
    const end = inputChange('End', '');
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('elapsed', { elapsedEndSeconds: null });
    inputChange('End', '2:10', 'Enter');
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('elapsed', { elapsedEndSeconds: 130 });
    inputChange('End', 'oops');
    expect((end as HTMLInputElement).value).toBe('1:00');
    inputChange('End', '3', 'Escape');
    expect((end as HTMLInputElement).value).toBe('1:00');
    expand('Clock');
    const target = screen.getByLabelText('Target time');
    fireEvent.change(target, { target: { value: '11:20:30' } });
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('clock', { targetTime: '11:20:30' });
    fireEvent.change(target, { target: { value: '' } });
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('clock', { targetTime: null });
    expect((within(group('Clock')).getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('timer panel', () => {
  it('uses focused row shortcuts without affecting child controls or clock timers', async () => {
    render(<Panel />);
    const row = group('Countdown');
    expect(row.getAttribute('data-shortcut-id')).toBe('count');
    row.focus();
    expect(document.activeElement).toBe(row);
    expect(fireEvent.keyDown(row, { key: ' ' })).toBe(false);
    expect(fixture.toggle).toHaveBeenCalledOnce();
    fireEvent.keyDown(row, { key: ' ', repeat: true });
    fireEvent.keyDown(row, { key: ' ', shiftKey: true });
    fireEvent.keyDown(group('Clock'), { key: ' ' });
    expect(fixture.toggle).toHaveBeenCalledOnce();
    fireEvent.keyDown(within(row).getByRole('button', { name: 'Reset' }), { key: ' ' });
    fireEvent.keyDown(within(row).getByRole('button', { name: 'Reset' }), { key: 'Delete' });
    expect(fixture.toggle).toHaveBeenCalledOnce();
    expect(fixture.deleteTimer).not.toHaveBeenCalled();
    fireEvent.keyDown(within(row).getByRole('button', { name: 'Reset' }), { key: 'F2' });
    expect(screen.queryByRole('textbox', { name: 'Timer name' })).toBeNull();
    fireEvent.keyDown(row, { key: 'F2', ctrlKey: true });
    expect(screen.queryByRole('textbox', { name: 'Timer name' })).toBeNull();
    expect(fireEvent.keyDown(row, { key: 'F2' })).toBe(false);
    const name = screen.getByRole('textbox', { name: 'Timer name' });
    fireEvent.change(name, { target: { value: 'Renamed' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(fixture.updateTimer).toHaveBeenCalledWith('count', { name: 'Renamed' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    fireEvent.keyDown(row, { key: 'F2' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Timer name' }), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    fireEvent.keyDown(document.activeElement!, { key: ' ' });
    expect(fixture.toggle).toHaveBeenCalledTimes(2);
  });

  it('handles empty and filtered lists, creation, toggles and resets', () => {
    fixture.timers = [];
    const view = render(<Panel />);
    expect(screen.getByText('No timers yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add timer' }));
    expect(fixture.createTimer).toHaveBeenCalledOnce();
    fixture.timers = [timer, elapsed, clock];
    view.rerender(<Panel search="count" />);
    expect(screen.queryByRole('group', { name: 'Elapsed' })).toBeNull();
    expect(within(group('Countdown')).getByText('05:00')).toBeTruthy();
    fireEvent.click(within(group('Countdown')).getByRole('button', { name: 'Start' }));
    fireEvent.click(within(group('Countdown')).getByRole('button', { name: 'Reset' }));
    expect(fixture.toggle).toHaveBeenCalledWith('count');
    expect(fixture.reset).toHaveBeenCalledWith('count');
    fixture.runStates = { count: { status: 'running' } };
    fixture.readings = { count: { text: '00:02', phase: 'running', color: '#ffcc00' } };
    view.rerender(<Panel />);
    expect(within(group('Countdown')).getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(within(group('Countdown')).getByText('00:02').style.color).toBe('rgb(255, 204, 0)');
    expect(within(group('Elapsed')).getByText('--:--')).toBeTruthy();
  });

  it('updates settings and maintains sorted threshold patches', async () => {
    fixture.timers = [timer];
    render(<Panel />);
    expand('Countdown');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Kind' }), { key: 'ArrowDown' });
    const kind = await screen.findByRole('option', { name: 'Elapsed' });
    fireEvent.pointerDown(kind);
    fireEvent.click(kind);
    expect(fixture.updateTimer).toHaveBeenCalledWith('count', { kind: 'elapsed' });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Format' }), { key: 'ArrowDown' });
    const format = await screen.findByRole('option', { name: 'HH:MM:SS' });
    fireEvent.pointerDown(format);
    fireEvent.click(format);
    expect(fixture.updateTimer).toHaveBeenCalledWith('count', { format: 'hh:mm:ss' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow overrun' }));
    expect(fixture.updateTimer).toHaveBeenCalledWith('count', { allowOverrun: true });
    fireEvent.click(screen.getByRole('button', { name: 'Add threshold' }));
    const addition = fixture.updateTimer.mock.calls.at(-1)?.[1] as { thresholds: { atSeconds: number; color: string }[] };
    expect(addition.thresholds.map((value) => value.atSeconds)).toEqual([30, 30]);
    expect(addition.thresholds[1].color).toBe('#facc15');
    inputChange('Threshold time', '0:10', 'Enter');
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('count', {
      thresholds: [{ ...timer.thresholds[0], atSeconds: 10 }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove threshold' }));
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('count', { thresholds: [] });
  }, 20000);

  it('sorts edited thresholds and updates their colours', () => {
    const later = { id: 'later', atSeconds: 60, color: '#ff0000' };
    fixture.timers = [{ ...timer, thresholds: [...timer.thresholds, later] }];
    render(<Panel />);
    expand('Countdown');
    const times = screen.getAllByRole('textbox', { name: 'Threshold time' });
    fireEvent.change(times[1], { target: { value: '0:05' } });
    fireEvent.keyDown(times[1], { key: 'Enter' });
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('count', {
      thresholds: [{ ...later, atSeconds: 5 }, timer.thresholds[0]],
    });
    const colors = screen.getAllByRole('textbox', { name: 'Threshold colour' });
    fireEvent.change(colors[0], { target: { value: '#123456' } });
    fireEvent.blur(colors[0]);
    expect(fixture.updateTimer).toHaveBeenLastCalledWith('count', {
      thresholds: [{ ...timer.thresholds[0], color: '#123456' }, later],
    });
  }, 30000);

  it('renames, duplicates and confirms deletion from the row menu', async () => {
    fixture.timers = [timer];
    render(<Panel />);
    async function choose(label: string) {
      fireEvent.contextMenu(group('Countdown'), { clientX: 30, clientY: 30 });
      const menu = await screen.findByRole('menu');
      fireEvent.click(within(menu).getByRole('menuitem', { name: label }));
    }
    await choose('Rename');
    const name = screen.getByRole('textbox', { name: 'Timer name' });
    fireEvent.change(name, { target: { value: 'New name' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(fixture.updateTimer).toHaveBeenCalledWith('count', { name: 'New name' });
    await choose('Duplicate');
    expect(fixture.duplicateTimer).toHaveBeenCalledWith('count');
    await choose('Delete');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(fixture.deleteTimer).not.toHaveBeenCalled();
    await choose('Delete');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fixture.deleteTimer).toHaveBeenCalledWith('count'));
    fixture.deleteTimer.mockRejectedValueOnce(new Error('Already deleted'));
    await choose('Delete');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fixture.deleteTimer).toHaveBeenCalledTimes(2));
  }, 30000);

  it('opens a chosen timer from the actions menu and runs bulk commands', async () => {
    fixture.timers = [timer, { ...timer, id: 'second' }];
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    try {
      render(<Panel />);
      fireEvent.click(screen.getByRole('button', { name: 'More timer actions' }));
      const menu = await screen.findByRole('menu');
      fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Edit timer' }), { key: 'ArrowRight' });
      const second = await screen.findByRole('menuitem', { name: 'Row 2 · Countdown' });
      fireEvent.click(second);
      const toggles = screen.getAllByRole('button', { name: 'Toggle timer settings' });
      await waitFor(() => expect(document.activeElement).toBe(toggles[1]));
      expect(toggles[1].getAttribute('aria-expanded')).toBe('true');
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      fireEvent.click(screen.getByRole('button', { name: 'More timer actions' }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Reset all' }));
      expect(fixture.resetAll).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'More timer actions' }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Pause all' }));
      expect(fixture.pauseAll).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  }, 30000);
});
