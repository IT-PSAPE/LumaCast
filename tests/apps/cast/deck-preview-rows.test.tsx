// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RowList } from '../../../apps/cast/renderer/features/items/row-list';
import { ScenePreview } from '../../../apps/cast/renderer/features/items/scene-preview';
import type { Row } from '../../../apps/cast/renderer/features/items/import-export-shared';
import type { RenderScene } from '@lumacast/composition';

vi.mock('../../../apps/cast/renderer/components/display/lazy-scene-stage', () => ({
  LazySceneStage: ({ scene }: { scene: { width: number } }) => <span>Preview {scene.width}</span>,
}));
afterEach(cleanup);

it('shows and toggles item and playlist rows, including the empty state', () => {
  const rows = [
    { kind: 'item', id: 'song', title: 'Song', item: { type: 'lyric', id: 'song' } },
    { kind: 'playlist', id: 'set', title: 'Morning set', playlist: { icon: null } },
  ] as Row[];
  const toggle = vi.fn();
  const view = render(<RowList rows={[]} isSelected={() => false} onToggle={toggle} emptyMessage="No items" />);
  expect(screen.getByText('No items')).toBeTruthy();
  view.rerender(<RowList rows={rows} isSelected={row => row.id === 'song'} onToggle={toggle} emptyMessage="No items" />);
  fireEvent.click(screen.getByText('Morning set').closest('[role="button"]')!);
  expect(toggle).toHaveBeenCalledWith(rows[1]);
  expect(screen.getByText('Song').closest('[role="button"]')?.getAttribute('aria-current')).toBe('true');
});

it('shows an empty preview until a scene is available', () => {
  const view = render(<ScenePreview scene={null} />);
  expect(screen.getByText('Empty')).toBeTruthy();
  view.rerender(<ScenePreview scene={{ width: 1920, height: 1080 } as RenderScene} />);
  expect(screen.getByText('Preview 1920')).toBeTruthy();
});
