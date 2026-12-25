import { Rating, SegmentedControl } from '@lumacast/ui';
import type { StarRule } from '../state/store';

const HOWS: readonly [StarRule['how'], string][] = [
  ['least', 'At least'],
  ['exactly', 'Exactly'],
  ['most', 'At most'],
];

/** Any number of stars, or a rule. "Exactly" without a star finds the photos that have none. */
export function StarFilter({ rule, onChange }: { rule: StarRule | null; onChange: (rule: StarRule | null) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <SegmentedControl
        fill
        label="Stars"
        value={rule?.how ?? 'any'}
        onValueChange={(how) =>
          onChange(how === 'any' ? null : { how: how as StarRule['how'], stars: rule?.stars ?? (how === 'exactly' ? 0 : 3) })
        }
      >
        <SegmentedControl.Label value="any" className="px-1">
          Any
        </SegmentedControl.Label>
        {HOWS.map(([how, label]) => (
          <SegmentedControl.Label key={how} value={how} className="px-1">
            {label}
          </SegmentedControl.Label>
        ))}
      </SegmentedControl>
      <Rating
        label="Number of stars"
        className="justify-center *:size-7"
        allowClear={rule?.how === 'exactly'}
        value={rule?.stars ?? 0}
        onValueChange={(stars) => onChange({ how: rule?.how ?? 'least', stars })}
      />
    </div>
  );
}

export function starWords({ how, stars }: StarRule): string {
  if (!stars) return 'no stars';
  const count = `${stars} ${stars === 1 ? 'star' : 'stars'}`;
  return how === 'least' ? `${count} and up` : how === 'most' ? `up to ${count}` : count;
}
