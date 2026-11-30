import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: Object.assign(
    (selector: (state: TestChordStore) => unknown) => selector(testStore),
    { getState: () => testStore },
  ),
}));

import { TransportBar } from '../../../../../../apps/chord/renderer/features/timeline/transport-bar';
import { useTimelineShortcuts } from '../../../../../../apps/chord/renderer/features/timeline/use-timeline-shortcuts';

function Harness() {
  useTimelineShortcuts();
  return (
    <div data-ui-region="workspace">
      <div data-testid="before-transport" />
      <TransportBar />
      <div data-testid="after-transport" />
    </div>
  );
}

beforeEach(() => {
  testStore = createTestStore();
});

afterEach(cleanup);

describe('TransportBar', () => {
  it('keeps the compact transport geometry and names its logical controls', () => {
    const { container } = render(<Harness />);
    const row = container.querySelector('[data-ui-region="transport-bar"]')!;

    expect(row.className).toContain('h-toolbar-sm');
    expect(row.className).toContain('gap-1');
    expect(row.className).toContain('px-2');
    expect(screen.getAllByRole('toolbar')).toHaveLength(2);
    expect(screen.getByRole('toolbar', { name: 'Timeline transport' })).toBeInTheDocument();
    expect(screen.getByRole('toolbar', { name: 'Timeline zoom and cue actions' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Frame navigation' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Zoom' })).toBeInTheDocument();
  });

  it('exposes the loop toggle state to assistive technology', () => {
    const { rerender } = render(<Harness />);
    const loop = screen.getByRole('button', { name: 'Loop' });
    expect(loop).toHaveAttribute('aria-pressed', 'false');

    testStore.playback.loop = true;
    rerender(<Harness />);

    expect(screen.getByRole('button', { name: 'Loop' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the faded frame controls labelled and reveals the group on keyboard focus', () => {
    render(<Harness />);
    const frameGroup = screen.getByRole('group', { name: 'Frame navigation' });
    expect(frameGroup.className).toContain('opacity-0');
    expect(frameGroup.className).toContain('focus-within:opacity-100');
    expect(frameGroup.className).toContain('group-hover:opacity-100');

    for (const label of ['Go to start', 'Step back one frame', 'Step forward one frame', 'Go to end']) {
      expect(within(frameGroup).getByRole('button', { name: label })).toBeInTheDocument();
    }
  });

  it('preserves frame-button actions and toolbar arrow roving', async () => {
    render(<Harness />);
    const transport = screen.getByRole('toolbar', { name: 'Timeline transport' });
    const previous = within(transport).getByRole('button', { name: 'Previous cue' });
    const play = within(transport).getByRole('button', { name: 'Play' });
    const zoomOut = within(transport).getByRole('button', { name: 'Zoom out' });

    previous.focus();
    fireEvent.keyDown(previous, { key: 'ArrowRight' });
    await act(async () => {});
    expect(play).toHaveFocus();
    expect(testStore.stepFrames).not.toHaveBeenCalled();

    let current = play;
    for (const label of [
      'Next cue', 'Loop', 'Go to start', 'Step back one frame', 'Step forward one frame',
      'Go to end', /0:00.*\//, 'Tap', 'Zoom out',
    ]) {
      fireEvent.keyDown(current, { key: 'ArrowRight' });
      await act(async () => {});
      current = within(transport).getByRole('button', { name: label });
      expect(current).toHaveFocus();
    }
    expect(current).toBe(zoomOut);

    fireEvent.click(screen.getByRole('button', { name: 'Go to start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Step back one frame' }));
    fireEvent.click(screen.getByRole('button', { name: 'Step forward one frame' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to end' }));
    expect(testStore.seek).toHaveBeenNthCalledWith(1, 0);
    expect(testStore.stepFrames).toHaveBeenNthCalledWith(1, -1);
    expect(testStore.stepFrames).toHaveBeenNthCalledWith(2, 1);
    expect(testStore.seek).toHaveBeenNthCalledWith(2, 10_000);
  });

  it('keeps the slider keys native and the zoom actions independently reachable', async () => {
    render(<Harness />);
    const slider = screen.getByRole('slider', { name: 'Zoom' });
    const transportToolbar = screen.getByRole('toolbar', { name: 'Timeline transport' });
    const zoomToolbar = screen.getByRole('toolbar', { name: 'Timeline zoom and cue actions' });
    const zoomIn = within(zoomToolbar).getByRole('button', { name: 'Zoom in' });
    const fit = within(zoomToolbar).getByRole('button', { name: 'Fit' });
    const cue = within(zoomToolbar).getByRole('button', { name: 'Cue' });

    expect(slider.tabIndex).toBe(0);
    expect(zoomIn.tabIndex).toBe(0);
    expect(transportToolbar.compareDocumentPosition(slider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slider.compareDocumentPosition(zoomToolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    slider.focus();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.keyDown(slider, { key: 'Home' });
    fireEvent.keyDown(slider, { key: 'End' });
    expect(testStore.setTimelineView).toHaveBeenNthCalledWith(1, { zoom: 81 });
    expect(testStore.setTimelineView).toHaveBeenNthCalledWith(2, { zoom: 10 });
    expect(testStore.setTimelineView).toHaveBeenNthCalledWith(3, { zoom: 800 });
    expect(testStore.stepFrames).not.toHaveBeenCalled();
    expect(testStore.seek).not.toHaveBeenCalled();
    expect(slider).toHaveFocus();

    fireEvent.keyDown(zoomIn, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(fit).toHaveFocus();
      expect(fit.tabIndex).toBe(0);
      expect(cue.tabIndex).toBe(-1);
    });
    fireEvent.keyDown(fit, { key: 'ArrowRight' });
    await act(async () => {});
    expect(cue).toHaveFocus();
  });

  it('leaves timeline frame shortcuts available when focus is outside the toolbar', () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByTestId('after-transport'), { key: 'ArrowRight' });
    expect(testStore.stepFrames).toHaveBeenCalledExactlyOnceWith(1);
  });
});
