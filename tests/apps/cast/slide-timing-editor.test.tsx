// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SlideTimingModal } from '../../../apps/cast/renderer/features/items/slide-timing-modal';

const state = vi.hoisted(() => ({
  item: { type: 'presentation', id: 'deck' } as { type: string; id: string } | null,
  slides: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  schedules: [{ id: 'saved', kind: 'slide-timing', itemRef: { type: 'presentation', id: 'deck' }, enabled: true,
    steps: [{ slideId: 'b', durationMs: 2500 }, { slideId: 'gone', durationMs: 4000 }, { slideId: 'a', durationMs: 1000 }] }],
  save: vi.fn(async () => {}),
  confirm: vi.fn(async () => true),
  close: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentItemRef: state.item }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ slidesForItemRef: () => state.slides }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback-schedules-context', () => ({
  usePlaybackSchedules: () => ({ schedules: state.schedules, saveSchedule: state.save }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useThumbnailScene: () => () => null,
}));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => state.confirm,
}));
// Exercise the real ordering hook with a deterministic drag gesture in jsdom.
vi.mock('../../../apps/cast/renderer/components/layout/sortable-list', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../apps/cast/renderer/components/layout/sortable-list')>();
  return {
    ...actual,
    useSortableItem: () => ({ containerRef: undefined, containerStyle: undefined, handleProps: {} }),
    SortableList: {
      Root: ({ children, ids, onDragStart, onDragEnd }: {
        children: React.ReactNode; ids: string[];
        onDragStart: (event: object) => void; onDragEnd: (event: object) => void;
      }) => <div>{children}<button onClick={() => {
        onDragStart({ active: { id: ids[0] } });
        onDragEnd({ active: { id: ids[0] }, over: { id: ids[ids.length - 1] } });
      }}>Test drag to end</button></div>,
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  state.item = { type: 'presentation', id: 'deck' };
  state.slides = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  state.save.mockResolvedValue(undefined);
  state.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

it('restores saved timing, adds new slides and saves reordered durations', async () => {
  render(<SlideTimingModal isOpen onClose={state.close} />);
  expect((screen.getByLabelText('Slide 1 duration in seconds') as HTMLInputElement).value).toBe('2.5');
  expect((screen.getByLabelText('Slide 3 duration in seconds') as HTMLInputElement).value).toBe('5');
  fireEvent.change(screen.getByLabelText('Slide 1 duration in seconds'), { target: { value: '1.234' } });
  fireEvent.click(screen.getByRole('button', { name: 'Test drag to end' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(state.close).toHaveBeenCalled());
  expect(state.save).toHaveBeenCalledWith({
    id: 'saved', kind: 'slide-timing', itemRef: { type: 'presentation', id: 'deck' }, enabled: true,
    steps: [{ slideId: 'a', durationMs: 1000 }, { slideId: 'c', durationMs: 5000 }, { slideId: 'b', durationMs: 1234 }],
  });
}, 30000);

it('validates durations and lets the user retry after a save failure', async () => {
  state.save.mockRejectedValueOnce(new Error('schedule unavailable'));
  render(<SlideTimingModal isOpen onClose={state.close} />);
  const duration = screen.getByLabelText('Slide 2 duration in seconds');
  fireEvent.change(duration, { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(screen.getByRole('alert').textContent).toContain('positive duration');
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.change(duration, { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert', { name: '' });
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('schedule unavailable'));
  expect(state.close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(state.close).toHaveBeenCalled());
}, 30000);

it('confirms discarding edits and detects slides removed while the editor is open', async () => {
  state.confirm.mockResolvedValueOnce(false);
  const view = render(<SlideTimingModal isOpen onClose={state.close} />);
  fireEvent.change(screen.getByLabelText('Slide 1 duration in seconds'), { target: { value: '6' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(state.confirm).toHaveBeenCalled());
  expect(state.close).not.toHaveBeenCalled();
  state.slides = [{ id: 'a' }, { id: 'c' }];
  view.rerender(<SlideTimingModal isOpen onClose={state.close} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(screen.getByRole('alert').textContent).toContain('slide was removed');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(state.close).toHaveBeenCalled());
}, 30000);

it('renders no editor without an item and handles an empty new schedule', () => {
  state.item = null;
  const view = render(<SlideTimingModal isOpen onClose={state.close} />);
  expect(screen.queryByText('Slide timing')).toBeNull();
  state.item = { type: 'lyric', id: 'song' };
  state.slides = [];
  view.rerender(<SlideTimingModal isOpen onClose={state.close} />);
  expect(screen.getByText('Add slides to set their timing.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
});
