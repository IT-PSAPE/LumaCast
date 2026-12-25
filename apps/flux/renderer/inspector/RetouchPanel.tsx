import type { Spot } from '@lumacast/photo-model';
import { Button, InspectorSections, SegmentedControl } from '@lumacast/ui';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { activeRecipe } from '../state/view';
import { BrushControls, useBrush, type BrushValues } from './BrushControls';
import { Section } from './Section';

const SPOTS = ['spots'] as const;

/** Sets the repair that is open, or the next one. */
export function RetouchPanel() {
  const store = useStore();
  const session = useSession();
  const { brush, set, controls } = useBrush();
  const active = useFlux((state) => state.active);
  const chosen = useFlux((state) => state.spot);
  const spots = useFlux((state) => activeRecipe(state)?.spots);
  const spot = spots?.find(({ id }) => id === chosen);
  const change = (values: Partial<Spot>) => (_photo: unknown, recipe: { spots: Spot[] }) => ({
    spots: recipe.spots.map((one) => (one.id === chosen ? { ...one, ...values } : one)),
  });
  const toSpot = ({ strength, ...rest }: Partial<BrushValues>): Partial<Spot> => ({
    ...rest,
    ...(strength === undefined ? {} : { opacity: strength }),
  });
  const ids = active ? [active] : [];
  const values = spot
    ? {
        values: { radius: spot.radius, feather: spot.feather, strength: spot.opacity },
        subject: spot.id,
        onDraft: (next: Partial<BrushValues>) => session.draft(change(toSpot(next)), ids),
        // The next repair starts the way this one ended up.
        onCommit: (next: Partial<BrushValues>) => {
          set(next);
          void session.edit(change(toSpot(next)), ids);
        },
        onCancel: session.cancelDraft,
      }
    : controls;
  function setMode(mode: Spot['mode']) {
    set({ mode });
    if (spot) void session.edit(change({ mode }), ids);
  }
  return (
    <InspectorSections storageKey="lumaflux.sections">
      <Section id="retouch" title="Repair" keys={SPOTS}>
        <SegmentedControl fill label="Kind" value={spot?.mode ?? brush.mode} onValueChange={(mode) => setMode(mode as Spot['mode'])}>
          <SegmentedControl.Label value="heal">Heal</SegmentedControl.Label>
          <SegmentedControl.Label value="clone">Clone</SegmentedControl.Label>
        </SegmentedControl>
        <BrushControls {...values} strength="Opacity" />
        <Button
          fullWidth
          disabled={!spot}
          onClick={() => {
            void session.edit((_photo, recipe) => ({ spots: recipe.spots.filter(({ id }) => id !== chosen) }), ids);
            store.set({ spot: null });
          }}
        >
          Remove this repair
        </Button>
      </Section>
    </InspectorSections>
  );
}
