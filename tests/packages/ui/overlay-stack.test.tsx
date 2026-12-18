// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { OverlayStackContext, useOverlayStack, useOverlayStackEntry, type OverlayStackValue } from '@lumacast/ui';

afterEach(cleanup);

type OverlayLayer = NonNullable<Parameters<typeof useOverlayStackEntry>[1]>;
type Entry = ReturnType<typeof useOverlayStackEntry>;
type Item = { key: string; layer: OverlayLayer; open: boolean };

function Probe({ open, layer, onEntry }: { open: boolean; layer: OverlayLayer; onEntry: (entry: Entry) => void }) {
  onEntry(useOverlayStackEntry(open, layer));
  return null;
}

function setup(initial: Item[]) {
  const entries: Record<string, Entry> = {};
  let stackValue!: OverlayStackValue;
  function Root({ items }: { items: Item[] }) {
    stackValue = useOverlayStack();
    return (
      <OverlayStackContext.Provider value={stackValue}>
        {items.map((item) => <Probe key={item.key} open={item.open} layer={item.layer} onEntry={(entry) => { entries[item.key] = entry; }} />)}
      </OverlayStackContext.Provider>
    );
  }
  const view = render(<Root items={initial} />);
  return { entries, stack: () => stackValue.stack, update: (items: Item[]) => act(() => view.rerender(<Root items={items} />)) };
}

it('keeps an open tooltip out of the stack and never topmost', () => {
  const { entries, stack } = setup([{ key: 'tip', layer: 'tooltip', open: true }]);
  expect(stack()).toEqual([]);
  expect(entries.tip.isTopmost).toBe(false);
});

it('registers a dialog as topmost and layers a tooltip above it, even when it opens later', () => {
  const tip: Item = { key: 'tip', layer: 'tooltip', open: true };
  const dialog: Item = { key: 'dialog', layer: 'modal', open: false };
  const { entries, stack, update } = setup([tip, dialog]);
  expect(stack()).toEqual([]);
  update([tip, { ...dialog, open: true }]);
  expect(stack()).toHaveLength(1);
  expect(entries.dialog.isTopmost).toBe(true);
  expect(entries.tip.isTopmost).toBe(false);
  expect(entries.tip.zIndex).toBeGreaterThan(entries.dialog.zIndex);
});
