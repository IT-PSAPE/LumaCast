import { Button, Label, Popover, SegmentedControl, ToggleGroup } from '@lumacast/ui';
import { Circle, Flag, Funnel, XCircle, type Icon } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useSession } from '../state/context';
import { useFlux, type Mark, type Rail as RailState } from '../state/store';
import { StarFilter, starWords } from './StarFilter';
import { Tiles } from './Tiles';

const MARKS: readonly [Mark, string, Icon][] = [
  ['picks', 'Picks', Flag],
  ['unflagged', 'Unflagged', Circle],
  ['rejects', 'Rejects', XCircle],
];

/** The photos that came along to Edit. The button that says which ones stays in place while they scroll. */
export function Rail() {
  const rail = useFlux((state) => state.rail);
  const shoot = useFlux((state) => state.shoot);
  const sort = useFlux((state) => state.sort);
  return (
    <section aria-label="Photos" className="flex size-full min-w-0 bg-primary">
      <div className="shrink-0 border-r border-secondary p-2">
        <RailFilter rail={rail} />
      </div>
      <div className="min-w-0 flex-1">
        <Tiles list={`${shoot}/${sort}/${JSON.stringify([rail.selected, rail.marks, rail.stars])}`} />
      </div>
    </section>
  );
}

function RailFilter({ rail }: { rail: RailState }) {
  const session = useSession();
  return (
    <Popover>
      <Popover.Trigger
        render={
          <Button
            title="Choose which photos are here"
            pressed={rail.own}
            className="h-full w-24 flex-col whitespace-normal px-2 text-center"
          >
            <Funnel aria-hidden="true" className="size-icon-md shrink-0" />
            {railWords(rail)}
          </Button>
        }
      />
      <Popover.Content placement="top-start" className="flex w-80 max-w-none flex-col gap-3 p-3">
        <header className="flex h-6 items-center justify-between">
          <Popover.Title className="text-label-md">Filter</Popover.Title>
          {rail.own ? (
            <Button size="sm" onClick={session.resetRail}>
              Reset
            </Button>
          ) : null}
        </header>
        {rail.chosen.length ? (
          <Group label="Photos">
            <SegmentedControl
              fill
              label="Photos"
              value={rail.selected ? 'selected' : 'all'}
              onValueChange={(value) => session.setRail({ selected: value === 'selected', marks: [] })}
            >
              <SegmentedControl.Label value="selected">Selected</SegmentedControl.Label>
              <SegmentedControl.Label value="all">Whole shoot</SegmentedControl.Label>
            </SegmentedControl>
          </Group>
        ) : null}
        <Group label="Flags">
          {/* The selection and the flags are two answers to the same question: a flag lets go of the selection. */}
          <ToggleGroup
            fill
            aria-label="Flags"
            value={rail.selected ? [] : rail.marks}
            onValueChange={(on) => session.setRail({ selected: false, marks: MARKS.map(([id]) => id).filter((id) => on.includes(id)) })}
          >
            {MARKS.map(([mark, label, Glyph]) => (
              <ToggleGroup.Button key={mark} value={mark} className="gap-1.5 px-1">
                <Glyph
                  aria-hidden="true"
                  weight={!rail.selected && rail.marks.includes(mark) ? 'fill' : undefined}
                  className="size-icon-sm shrink-0"
                />
                {label}
              </ToggleGroup.Button>
            ))}
          </ToggleGroup>
        </Group>
        <Group label="Stars">
          <StarFilter rule={rail.stars} onChange={(stars) => session.setRail({ stars })} />
        </Group>
      </Popover.Content>
    </Popover>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label.sm tone="secondary">{label}</Label.sm>
      {children}
    </div>
  );
}

/** Everything that narrows the rail, such as "Picks, 3 stars and up". */
export function railWords({ selected, marks, stars }: Pick<RailState, 'selected' | 'marks' | 'stars'>): string {
  const names = MARKS.filter(([mark]) => marks.includes(mark)).map(([, label]) => label);
  const who = selected
    ? 'Selected'
    : !marks.length || marks.length === MARKS.length
      ? 'All'
      : marks.length === 2 && !marks.includes('rejects')
        ? 'No rejects'
        : names.join(', ');
  return stars ? `${who}, ${starWords(stars)}` : who;
}
