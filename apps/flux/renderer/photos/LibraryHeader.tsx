import { Button, DotsThree, DropdownMenu, Panel, Popover, SegmentedControl, Slider, Tabs } from '@lumacast/ui';
import { Rectangle, SquaresFour, Star } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useSession } from '../state/context';
import { limits } from '../state/prefs';
import { useFlux, useStore, type Filter, type Sort } from '../state/store';
import { StarFilter, starWords } from './StarFilter';
import { UndoButtons } from './UndoButtons';

const FILTERS: readonly [Filter, string][] = [
  ['all', 'All'],
  ['picks', 'Picks'],
  ['unflagged', 'Unflagged'],
  ['rejects', 'Rejects'],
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
  const stars = useFlux((state) => state.stars);
  const sort = useFlux((state) => state.sort);
  const grid = useFlux((state) => state.grid);
  const prefs = useFlux((state) => state.prefs);
  return (
    <Panel.Subheader leadingTabs>
      <div className="flex min-w-0 items-center gap-2 self-stretch">
        <Tabs value={filter} onValueChange={(value) => session.setFilter(value as Filter)} className="min-w-0 self-stretch">
          <Tabs.List divided={false} aria-label="Show">
            {FILTERS.map(([id, label]) => (
              <Tabs.Tab key={id} value={id}>
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
        <Popover>
          <Popover.Trigger
            render={
              <Button title="Filter by stars" pressed={stars !== null}>
                <Star weight={stars ? 'fill' : 'regular'} className="size-button-glyph" />
                {stars ? starWords(stars) : 'Stars'}
              </Button>
            }
          />
          <Popover.Content placement="bottom-start" className="w-72 max-w-none p-3">
            <StarFilter rule={stars} onChange={session.setStars} />
          </Popover.Content>
        </Popover>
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
