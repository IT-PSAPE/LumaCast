import { ArrowClockwise, ArrowCounterClockwise, Button, cn, InspectorSections } from '@lumacast/ui';
import { DeviceRotate, FlipHorizontal, FlipVertical, UsersThree } from '@phosphor-icons/react';
import { aspectOf, SHAPES, shapeName, shapeOf, type Shape } from '../stage/crop-frame';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { activePhoto, activeRecipe } from '../state/view';
import { ControlSlider } from './ControlSlider';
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
  const photo = useFlux(activePhoto);
  const recipe = useFlux(activeRecipe);
  const chosen = useFlux((state) => state.shape);
  const straighten = useNumberField('straighten', ANGLE);
  const across = useNumberField('perspectiveX', LEAN);
  const down = useNumberField('perspectiveY', LEAN);
  if (!photo || !recipe) return null;
  const shape: Shape = chosen ?? shapeOf(recipe.crop, photo, recipe);
  return (
    <InspectorSections storageKey="lumaflux.sections">
      <Section
        id="shape"
        title="Shape"
        keys={CROP}
        actions={
          <Button.Icon
            size="sm"
            label="Swap width and height"
            title="Swap width and height"
            pressed={shape.swap}
            disabled={shape.id === 'free' || shape.id === '1:1'}
            onClick={() => session.setShape({ ...shape, swap: !shape.swap })}
          >
            <DeviceRotate />
          </Button.Icon>
        }
      >
        <div role="group" aria-label="Shape" data-enter-is-done="" className="grid grid-cols-12 gap-1">
          {/* Pressing the shape it already has must not move the frame back to the middle. */}
          {SHAPES.map(([id], index) => (
            <Button
              key={id}
              size="lg"
              className={cn('px-0', index < 3 ? 'col-span-4' : 'col-span-3')}
              pressed={shape.id === id}
              onClick={() => {
                if (id !== shape.id) session.setShape({ id, swap: shape.swap && id !== 'free' && id !== '1:1' });
              }}
            >
              {shapeName(id, aspectOf({ id, swap: shape.swap }, photo, recipe))}
            </Button>
          ))}
        </div>
        <Button fullWidth loading={asking === 'people'} onClick={() => void session.framePeople(shape)}>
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
