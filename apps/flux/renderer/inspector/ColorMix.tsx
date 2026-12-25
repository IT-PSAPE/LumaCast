import { mixerColors, type MixerColor } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import { useState } from 'react';
import { useFlux } from '../state/store';
import { activeRecipe } from '../state/view';
import { ControlSlider } from './ControlSlider';
import { mixerOf, orNull, useNumber } from './use-edits';

/** Where each color sits, only for its chip. */
const SWATCH: Record<MixerColor, string> = {
  red: '#e5484d',
  orange: '#f2873f',
  yellow: '#e8c93a',
  green: '#4cb05e',
  aqua: '#3ab8bd',
  blue: '#4a7fe0',
  purple: '#8a63d6',
  magenta: '#d659a8',
};
const RANGE = { min: -100, max: 100, step: 1 };
const PARTS = [
  ['hue', 'Hue'],
  ['saturation', 'Saturation'],
  ['luminance', 'Luminance'],
] as const;

export function ColorMix() {
  const [color, setColor] = useState<MixerColor>('orange');
  const mixer = useFlux((state) => activeRecipe(state)?.mixer ?? null);
  return (
    <>
      <div role="radiogroup" aria-label="Color" className="flex justify-between pb-1.5">
        {mixerColors.map((id, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={id === color}
            aria-label={id}
            title={id[0]!.toUpperCase() + id.slice(1)}
            tabIndex={id === color ? 0 : -1}
            onClick={() => setColor(id)}
            onKeyDown={(event) => {
              const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              const next = mixerColors[index + by];
              if (by && next) {
                event.preventDefault();
                setColor(next);
                (event.currentTarget.parentElement?.children[index + by] as HTMLElement).focus();
              }
            }}
            className={cn(
              'relative flex size-7 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
              id === color && 'ring-2 ring-inset ring-(--text-color-primary)',
            )}
          >
            <span className="size-4.5 rounded-full" style={{ background: SWATCH[id] }} />
            {mixer && Object.values(mixer[id]).some(Boolean) ? (
              <span className="absolute -bottom-1.5 size-1 rounded-full bg-brand" />
            ) : null}
          </button>
        ))}
      </div>
      {PARTS.map(([part, label]) => (
        <Part key={part} color={color} part={part} label={label} />
      ))}
    </>
  );
}

function Part({ color, part, label }: { color: MixerColor; part: 'hue' | 'saturation' | 'luminance'; label: string }) {
  const edit = useNumber(
    (recipe) => recipe.mixer?.[color][part] ?? 0,
    (recipe, value) => {
      const mixer = mixerOf(recipe);
      return { mixer: orNull.mixer({ ...mixer, [color]: { ...mixer[color], [part]: value } }) };
    },
    RANGE,
  );
  return <ControlSlider {...edit} subject={`${edit.subject}/${color}`} label={label} {...RANGE} />;
}
