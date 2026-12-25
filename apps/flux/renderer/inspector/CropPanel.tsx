import { ArrowClockwise, ArrowCounterClockwise, Button, InspectorSections } from '@lumacast/ui';
import { DeviceRotate, FlipHorizontal, FlipVertical, LockSimple, LockSimpleOpen, UsersThree } from '@phosphor-icons/react';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { activeRatio } from '../state/view';
import { ControlSlider } from './ControlSlider';
import { RatioMenu } from './RatioMenu';
import { Section } from './Section';
import { useNumberField } from './use-edits';

const CROP = ['crop'] as const;
const TURN = ['rotation', 'flipX', 'flipY', 'straighten'] as const;
const PERSPECTIVE = ['perspectiveX', 'perspectiveY'] as const;
const ANGLE = { min: -45, max: 45, step: 0.1 };
const LEAN = { min: -100, max: 100, step: 1 };
const degrees = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)}°`;

export function CropPanel() {
  const session = useSession();
  const asking = useFlux((state) => state.asking);
  const ratio = useFlux(activeRatio);
  const locked = useFlux((state) => state.ratioLock);
  const straighten = useNumberField('straighten', ANGLE);
  const across = useNumberField('perspectiveX', LEAN);
  const down = useNumberField('perspectiveY', LEAN);
  if (!ratio) return null;
  return (
    <InspectorSections storageKey="lumaflux.sections">
      <Section id="shape" title="Ratio" keys={CROP}>
        {/* Choosing a ratio is not the end of cropping, so there Enter is. */}
        <div data-enter-is-done="" className="flex items-center gap-1">
          <RatioMenu now={ratio} />
          <Button.Icon
            label="Swap width and height"
            title="Swap width and height (X)"
            disabled={ratio.name === '1:1'}
            onClick={session.swapRatio}
          >
            <DeviceRotate />
          </Button.Icon>
          <Button.Icon
            label="Keep the ratio while dragging"
            title={locked ? 'Ratio is locked (A)' : 'Ratio is free (A)'}
            pressed={locked}
            onClick={session.toggleRatioLock}
          >
            {locked ? <LockSimple /> : <LockSimpleOpen />}
          </Button.Icon>
        </div>
        <Button fullWidth loading={asking === 'people'} onClick={() => void session.framePeople()}>
          <UsersThree className="size-button-glyph" />
          Frame people
        </Button>
      </Section>
      <Section
        id="turn"
        title="Rotate"
        keys={TURN}
        actions={
          <Button size="sm" label="Auto straighten" loading={asking === 'straighten'} onClick={() => void session.autoStraighten()}>
            Auto
          </Button>
        }
      >
        <ControlSlider {...straighten} label="Angle" {...ANGLE} format={degrees} />
        <div className="grid grid-cols-4 gap-1">
          <Button label="Turn left" title="Turn left" onClick={() => void session.turn(-1)}>
            <ArrowCounterClockwise className="size-icon-md" />
          </Button>
          <Button label="Turn right" title="Turn right" onClick={() => void session.turn(1)}>
            <ArrowClockwise className="size-icon-md" />
          </Button>
          <Button label="Mirror left to right" title="Mirror left to right" onClick={() => void session.mirror('x')}>
            <FlipHorizontal className="size-icon-md" />
          </Button>
          <Button label="Mirror top to bottom" title="Mirror top to bottom" onClick={() => void session.mirror('y')}>
            <FlipVertical className="size-icon-md" />
          </Button>
        </div>
      </Section>
      <Section id="perspective" title="Perspective" keys={PERSPECTIVE}>
        <ControlSlider {...across} label="Horizontal" {...LEAN} />
        <ControlSlider {...down} label="Vertical" {...LEAN} />
      </Section>
    </InspectorSections>
  );
}
