import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BinControlsProvider } from '@renderer/components/controls/bin-controls';
import { DeckBinPanel } from '../../../../../../apps/cast/renderer/features/items/deck-bin-panel';

const mocks = vi.hoisted(() => ({
  deckBin: { value: null as unknown },
  createItem: { value: null as unknown },
  navigation: { value: null as unknown },
  virtualItems: [
    { index: 0, key: 'row-0', start: 0 },
    { index: 1, key: 'row-1', start: 32 },
    { index: 3, key: 'row-3', start: 96 },
    { index: 4, key: 'row-4', start: 128 },
  ],
  totalSize: 400,
  measureElement: vi.fn(),
  scrollToIndex: vi.fn(),
}));

vi.mock('../../../../../../apps/cast/renderer/features/items/use-deck-bin', () => ({
  useDeckBin: () => mocks.deckBin.value,
}));

vi.mock('../../../../../../apps/cast/renderer/features/items/create-item', () => ({
  useCreateItem: () => mocks.createItem.value,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => mocks.navigation.value,
}));

vi.mock('@lumacast/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lumacast/ui')>();
  return { ...actual, useConfirm: () => vi.fn(async () => true) };
});

vi.mock('../../../../../../apps/cast/renderer/features/items/use-duplicate-item', () => ({
  useDuplicateItem: vi.fn(),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({
    mutatePatch: vi.fn(),
    setStatusText: vi.fn(),
  }),
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: vi.fn(() => ({
    getVirtualItems: () => mocks.virtualItems,
    getTotalSize: () => mocks.totalSize,
    measureElement: mocks.measureElement,
    scrollToIndex: mocks.scrollToIndex,
  })),
}));

vi.mock('../../../../../../apps/cast/renderer/features/items/item-bin-row-body', () => ({
  ItemBinRow: ({ item }: { item: { title: string } }) => <div>{item.title}</div>,
}));

vi.mock('../../../../../../apps/cast/renderer/features/items/item-bin-tile-body', () => ({
  ItemBinTile: ({ item }: { item: { title: string } }) => <div>{item.title}</div>,
}));

function renderPanel() {
  mocks.createItem.value = { open: vi.fn(), close: vi.fn() };
  mocks.navigation.value = { deleteItem: vi.fn(), moveItem: vi.fn() };
  mocks.deckBin.value = {
    sections: [
      { type: 'lyric', label: 'Lyrics', items: [{ id: 'l-1', title: 'Song A' }, { id: 'l-2', title: 'Song B' }] },
      { type: 'presentation', label: 'Presentations', items: [] },
    ],
    editingItemRef: null,
    browseItem: vi.fn(),
    isDetachedDeckBrowser: false,
    currentDrawerItemRef: null,
    handleRename: vi.fn(),
    handleMove: vi.fn(),
    slidesByItem: new Map(),
  };

  render(
    <BinControlsProvider
      searchValue=""
      onSearchChange={vi.fn()}
      viewMode="list"
      onViewModeChange={vi.fn()}
      grid={null}
    >
      <DeckBinPanel />
    </BinControlsProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.measureElement.mockReset();
  mocks.scrollToIndex.mockReset();
});

describe('DeckBinPanel virtualization', () => {
  it('keeps section headers and empty sections while windowing grouped rows', () => {
    renderPanel();

    expect(screen.getByText('Lyrics')).not.toBeNull();
    expect(screen.getByText('Song A')).not.toBeNull();
    expect(screen.queryByText('Song B')).toBeNull();
    expect(screen.getByText('Presentations')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Create presentation' })).not.toBeNull();
  });
});
