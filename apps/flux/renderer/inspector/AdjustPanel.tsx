import { adjustmentControls, type AdjustmentKey } from '@lumacast/photo-model';
import { Button, Checkbox, InspectorSections, Label } from '@lumacast/ui';
import { Eyedropper } from '@phosphor-icons/react';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { ColorMix } from './ColorMix';
import { ControlSlider } from './ControlSlider';
import { CurveEditor } from './CurveEditor';
import { Grading } from './Grading';
import { LensProfile } from './LensProfile';
import { Looks } from './Looks';
import { Section } from './Section';
import { shared, useField, useNumberField } from './use-edits';

const CLOSED = ['curve', 'mixer', 'grading', 'effects', 'detail', 'lens'];
const LOOK = ['look'] as const;
const CURVE = ['curves'] as const;
const MIXER = ['mixer'] as const;
const GRADING = ['grading'] as const;
const keysOf = (group: string) => adjustmentControls.filter((control) => control[5] === group).map(([key]) => key);
const LIGHT = keysOf('Light');
const COLOR = [...keysOf('Color'), 'monochrome'] as const;
const EFFECTS = keysOf('Effects');
const DETAIL = keysOf('Detail');
const LENS = [...keysOf('Lens'), 'lensProfileOn'] as const;

export function AdjustPanel() {
  const session = useSession();
  const store = useStore();
  const asking = useFlux((state) => state.asking);
  const picking = useFlux((state) => state.picking);
  const monochrome = useField('monochrome');
  return (
    <InspectorSections storageKey="lumaflux.sections" closedAtFirst={CLOSED}>
      <Section id="looks" title="Looks" keys={LOOK} actions={<MixedLooks />}>
        <Looks />
      </Section>
      <Section
        id="light"
        title="Light"
        keys={LIGHT}
        actions={
          <Button size="sm" label="Auto light" loading={asking === 'light'} onClick={() => void session.autoLight()}>
            Auto
          </Button>
        }
      >
        <Controls group="Light" />
      </Section>
      <Section
        id="color"
        title="Color"
        keys={COLOR}
        actions={
          <>
            <Button.Icon
              size="sm"
              label="Pick something gray"
              title="Pick something gray"
              pressed={picking}
              onClick={() => store.set({ picking: !picking })}
            >
              <Eyedropper />
            </Button.Icon>
            <Button size="sm" label="Auto color" loading={asking === 'color'} onClick={() => void session.autoBalance()}>
              Auto
            </Button>
          </>
        }
      >
        <Controls group="Color" />
        <Checkbox
          label="Black & white"
          checked={monochrome.value === true}
          indeterminate={monochrome.value === null}
          onCheckedChange={monochrome.onCommit}
        />
      </Section>
      <Section id="curve" title="Curve" keys={CURVE}>
        <CurveEditor />
      </Section>
      <Section id="mixer" title="Color mix" keys={MIXER}>
        <ColorMix />
      </Section>
      <Section id="grading" title="Grading" keys={GRADING}>
        <Grading />
      </Section>
      <Section id="effects" title="Effects" keys={EFFECTS}>
        <Controls group="Effects" />
      </Section>
      <Section id="detail" title="Detail" keys={DETAIL}>
        <Controls group="Detail" />
      </Section>
      <Section id="lens" title="Lens" keys={LENS}>
        <LensProfile />
        <Controls group="Lens" />
      </Section>
    </InspectorSections>
  );
}

function MixedLooks() {
  const mixed = useFlux((state) => shared(state, (recipe) => recipe.look?.id ?? '') === null);
  return mixed ? (
    <Label.sm tone="muted" className="px-1">
      Mixed
    </Label.sm>
  ) : null;
}
function Controls({ group }: { group: string }) {
  return (
    <>
      {adjustmentControls
        .filter((control) => control[5] === group)
        .map((control) => (
          <Control key={control[0]} control={control} />
        ))}
    </>
  );
}
function Control({ control: [key, label, min, max, step] }: { control: readonly [AdjustmentKey, string, number, number, number, string] }) {
  const range = { min, max, step };
  return <ControlSlider {...useNumberField(key, range)} label={label} {...range} />;
}
