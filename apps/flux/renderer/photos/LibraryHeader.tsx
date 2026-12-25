import { Button, DotsThree, DropdownMenu, Panel, Rating, SegmentedControl, Slider, Tabs } from '@lumacast/ui';
import { Rectangle, SquaresFour } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { plural } from '../../shared/text';
import { useSession } from '../state/context';
import { limits } from '../state/prefs';
import { useFlux, useStore, type Filter, type Sort } from '../state/store';
import { UndoButtons } from './UndoButtons';

const FILTERS: readonly [Filter, string][] = [
  ['all', 'All'],
  ['picks', 'Picks'],
  ['unflagged', 'Unflagged'],
  ['rejects', 'Rejects'],
  ['starred', 'Starred'],
];
const SORTS: readonly [Sort, string][] = [
  ['time', 'Time taken'],
  ['name', 'Name'],
  ['rating', 'Stars'],
];

/** What Library shows, and how. */
export function LibraryHeader({ actions }: { actions: ReactNode }) {
  const store = useStore();
  const session = useSession();
  const filter = useFlux((state) => state.filter);
  const least = useFlux((state) => state.least);
  const sort = useFlux((state) => state.sort);
  const grid = useFlux((state) => state.grid);
  const prefs = useFlux((state) => state.prefs);
  return (
    <Panel.Subheader leadingTabs>
      {/* With the padding of a tab, the first one starts where the titles of other panels do. */}
      <div className="flex min-w-0 items-center gap-2 self-stretch ps-1">
        <Tabs value={filter} onValueChange={(value) => session.setFilter(value as Filter)} className="min-w-0 self-stretch">
          <Tabs.List divided={false} aria-label="Show">
            {FILTERS.map(([id, label]) => (
              <Tabs.Tab key={id} value={id}>
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
        {filter === 'starred' ? (
          <div title={`${plural(least, 'star')} and up`} className="flex shrink-0">
            <Rating label="This many stars and up" allowClear={false} value={least} onValueChange={session.setLeast} />
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        {grid ? (
          <Slider
            size="md"
            className="mr-1 w-36"
            label="Size"
            min={limits.tileSize.min}
            max={limits.tileSize.max}
            step={1}
            value={prefs.tileSize}
            onValueChange={(tileSize) => session.setPrefs({ tileSize })}
          />
        ) : null}
        <SegmentedControl
          label="Photos as"
          value={grid ? 'grid' : 'single'}
          onValueChange={(value) => store.set({ grid: value === 'grid' })}
        >
          <SegmentedControl.Icon value="grid" aria-label="Grid" title="Grid (G)">
            <SquaresFour />
          </SegmentedControl.Icon>
          <SegmentedControl.Icon value="single" aria-label="One photo" title="One photo (G)">
            <Rectangle />
          </SegmentedControl.Icon>
        </SegmentedControl>
        <UndoButtons />
        {actions}
        <DropdownMenu
          align="end"
          label="Order"
          trigger={
            <Button.Icon label="Order" title="Order">
              <DotsThree weight="bold" />
            </Button.Icon>
          }
          entries={[
            { heading: 'Order by' },
            ...SORTS.map(([id, label]) => ({ id, label, checked: sort === id, onSelect: () => session.setSort(id) })),
          ]}
        />
      </div>
    </Panel.Subheader>
  );
}
