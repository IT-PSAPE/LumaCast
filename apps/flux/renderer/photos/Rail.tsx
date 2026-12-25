import { Button, Checkbox, Popover } from '@lumacast/ui';
import { Funnel } from '@phosphor-icons/react';
import { useSession } from '../state/context';
import { useFlux, type Mark, type Rail as RailState } from '../state/store';
import { StarFilter, starWords } from './StarFilter';
import { Tiles } from './Tiles';

const MARKS: readonly [Mark, string][] = [
  ['picks', 'Picks'],
  ['unflagged', 'Unflagged'],
  ['rejects', 'Rejects'],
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
  // The selection and the marks are two answers to the same question: taking one lets go of the other.
  const toggle = (mark: Mark, on: boolean) => {
    const old = rail.selected ? [] : rail.marks;
    session.setRail({ selected: false, marks: MARKS.map(([id]) => id).filter((id) => (id === mark ? on : old.includes(id))) });
  };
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
      <Popover.Content placement="top-start" className="flex w-72 max-w-none flex-col gap-3 p-3">
        <div className="flex flex-col gap-2">
          {rail.chosen.length ? (
            <Checkbox
              label="Selected in Library"
              checked={rail.selected}
              onCheckedChange={(selected) => session.setRail({ selected, ...(selected ? {} : { marks: [] }) })}
            />
          ) : null}
          {MARKS.map(([mark, label]) => (
            <Checkbox
              key={mark}
              label={label}
              checked={!rail.selected && rail.marks.includes(mark)}
              onCheckedChange={(on) => toggle(mark, on)}
            />
          ))}
        </div>
        <StarFilter rule={rail.stars} onChange={(stars) => session.setRail({ stars })} />
      </Popover.Content>
    </Popover>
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
