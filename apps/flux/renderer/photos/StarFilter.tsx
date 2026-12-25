import { Rating, SegmentedControl } from '@lumacast/ui';
import type { StarRule } from '../state/store';

const HOWS: readonly [StarRule['how'], string, string][] = [
  ['least', '≥', 'At least'],
  ['exactly', '=', 'Exactly'],
  ['most', '≤', 'At most'],
];

/** Any number of stars, or a rule. "Exactly" without a star finds the photos that have none. */
export function StarFilter({ rule, onChange }: { rule: StarRule | null; onChange: (rule: StarRule | null) => void }) {
  const how = rule?.how ?? 'least';
  const stars = rule?.stars ?? 0;
  const change = (next: StarRule) => onChange(next.how === 'least' && !next.stars ? null : next);
  return (
    <div className="flex gap-1">
      <SegmentedControl label="How many stars" value={how} onValueChange={(next) => change({ how: next as StarRule['how'], stars })}>
        {HOWS.map(([id, sign, words]) => (
          <SegmentedControl.Label key={id} value={id} aria-label={words} title={words} className="h-6 w-7 px-0 py-0 text-label-md">
            {sign}
          </SegmentedControl.Label>
        ))}
      </SegmentedControl>
      <Rating
        label="Stars"
        className="flex h-7 min-w-0 flex-1 items-center justify-around rounded-container bg-surface-hover px-1"
        value={stars}
        onValueChange={(next) => change({ how, stars: next })}
      />
    </div>
  );
}

export function starWords({ how, stars }: StarRule): string {
  if (!stars) return 'no stars';
  const count = `${stars} ${stars === 1 ? 'star' : 'stars'}`;
  return how === 'least' ? `${count} and up` : how === 'most' ? `up to ${count}` : count;
}
