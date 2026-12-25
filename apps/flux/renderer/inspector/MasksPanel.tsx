import {
  maskControls,
  neutralMaskAdjustments,
  outputToImage,
  type Mask,
  type MaskAdjustmentKey,
  type MaskShape,
} from '@lumacast/photo-model';
import {
  Button,
  Checkbox,
  cn,
  DropdownMenu,
  InlineRenameInput,
  InspectorSections,
  Label,
  ListRow,
  Plus,
  RangeSlider,
  SegmentedControl,
  Toolbar,
} from '@lumacast/ui';
import { Circle, Eye, EyeSlash, Gradient, PaintBrush, SelectionBackground, Sun, Trash, type Icon } from '@phosphor-icons/react';
import { Fragment, useState, type ReactNode } from 'react';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { activePhoto, activeRecipe, partOf } from '../state/view';
import { BrushControls, useBrush } from './BrushControls';
import { ControlSlider } from './ControlSlider';
import { kindName, KINDS, MOST_MASKS, MOST_PARTS, newMask, newShape, type Kind } from './masks';
import { Section } from './Section';

const MASKS = ['masks'] as const;
const NO_MASKS: readonly Mask[] = [];
const ICONS: Record<Kind, Icon> = { linear: Gradient, radial: Circle, brush: PaintBrush, luminance: Sun };
type Update = (mask: Mask) => Mask;

/** Changes the open mask of the open photo. */
function useMask() {
  const session = useSession();
  const active = useFlux((state) => state.active);
  const chosen = useFlux((state) => state.mask);
  const mask = useFlux((state) => (state.mask ? activeRecipe(state)?.masks.find(({ id }) => id === state.mask) : undefined));
  const ids = active ? [active] : [];
  const on = (id: string | null, update: Update) => (_photo: unknown, recipe: { masks: Mask[] }) => ({
    masks: recipe.masks.map((one) => (one.id === id ? update(one) : one)),
  });
  return {
    mask,
    ids,
    draft: (update: Update) => session.draft(on(chosen, update), ids),
    edit: (update: Update, id = chosen) => void session.edit(on(id, update), ids),
    cancel: session.cancelDraft,
  };
}

export function MasksPanel() {
  const open = useMask().mask;
  return (
    <InspectorSections storageKey="lumaflux.sections">
      <MaskList />
      {open ? <OpenMask mask={open} /> : null}
    </InspectorSections>
  );
}

/** Every mask with its parts beneath it. What is chosen here is what the stage and the sliders are about. */
function MaskList() {
  const store = useStore();
  const session = useSession();
  const photo = useFlux(activePhoto);
  const recipe = useFlux(activeRecipe);
  const show = useFlux((state) => state.showMask);
  const { mask: open, ids, edit } = useMask();
  const at = useFlux((state) => (open ? partOf(state, open) : 0));
  const [renaming, setRenaming] = useState<string | null>(null);
  const masks = recipe?.masks ?? NO_MASKS;
  const shapeOf = (kind: Kind) => newShape(kind, outputToImage([0.5, 0.5], photo!, recipe!));
  // Shows where a mask works when another one is opened; a second press on the same one leaves that alone.
  const choose = (mask: Mask, index = 0) =>
    store.set({ mask: mask.id, part: { mask: mask.id, index }, ...(mask.id === open?.id && index === at ? {} : { showMask: true }) });
  function add(kind: Kind) {
    const mask = newMask(shapeOf(kind), masks);
    store.set({ mask: mask.id, part: null, showMask: true });
    void session.edit((_photo, now) => ({ masks: [...now.masks, mask] }), ids);
  }
  function addPart(mask: Mask, kind: Kind, op: 'add' | 'subtract') {
    const shape = shapeOf(kind);
    store.set({ part: { mask: mask.id, index: mask.parts.length }, showMask: true });
    edit((one) => ({ ...one, parts: [...one.parts, { op, on: true, shape }] }), mask.id);
  }
  function remove(mask: Mask) {
    if (mask.id === open?.id) store.set({ mask: null });
    void session.edit((_photo, now) => ({ masks: now.masks.filter(({ id }) => id !== mask.id) }), ids);
  }
  const kinds = (mask: Mask, op: 'add' | 'subtract') =>
    KINDS.map(([kind, label]) => ({ id: `${op}-${kind}`, label, onSelect: () => addPart(mask, kind, op) }));
  const rename = (mask: Mask, name: string) => {
    setRenaming(null);
    if (name && name !== mask.name) edit((one) => ({ ...one, name }), mask.id);
  };
  return (
    <Section
      id="masks"
      title="Masks"
      keys={MASKS}
      actions={
        <Button.Icon
          size="sm"
          label="Show where the mask works"
          title="Show where it works (O)"
          disabled={!open}
          pressed={open !== undefined && show}
          onClick={() => store.set({ showMask: !show })}
        >
          <SelectionBackground />
        </Button.Icon>
      }
    >
      <Toolbar variant="segmented" label="Add a mask">
        {KINDS.map(([kind, label]) => {
          const Shape = ICONS[kind];
          return (
            <Toolbar.Button
              key={kind}
              icon
              variant="ghost"
              label={`Add ${label.toLowerCase()} mask`}
              title={`${label} mask`}
              disabled={!photo || masks.length >= MOST_MASKS}
              onClick={() => add(kind)}
            >
              <Shape className="size-icon-md" />
            </Toolbar.Button>
          );
        })}
      </Toolbar>
      {masks.length ? (
        <div className="-mx-2 flex flex-col">
          {masks.map((mask) => {
            const isOpen = mask.id === open?.id;
            const several = mask.parts.length > 1;
            return (
              <Fragment key={mask.id}>
                <Row
                  icon={ICONS[mask.parts[0]!.shape.type]}
                  name={mask.name}
                  on={mask.enabled}
                  selected={isOpen && !several}
                  onClick={() => choose(mask)}
                  onRename={() => setRenaming(mask.id)}
                  onToggle={() => edit((one) => ({ ...one, enabled: !one.enabled }), mask.id)}
                  onRemove={() => remove(mask)}
                  field={
                    renaming === mask.id ? (
                      <InlineRenameInput
                        value={mask.name}
                        label="Mask name"
                        maxLength={80}
                        onCancel={() => setRenaming(null)}
                        onCommit={(name) => rename(mask, name)}
                      />
                    ) : null
                  }
                  more={
                    isOpen ? (
                      <DropdownMenu
                        label="Add to or take from this mask"
                        align="end"
                        disabled={mask.parts.length >= MOST_PARTS}
                        trigger={
                          <Button.Icon size="sm" variant="ghost" label="Add to or take from this mask" title="Add or subtract">
                            <Plus />
                          </Button.Icon>
                        }
                        entries={[{ heading: 'Add' }, ...kinds(mask, 'add'), { heading: 'Subtract' }, ...kinds(mask, 'subtract')]}
                      />
                    ) : null
                  }
                />
                {several
                  ? mask.parts.map((part, index) => (
                      <Row
                        key={index}
                        inset
                        icon={ICONS[part.shape.type]}
                        name={part.op === 'subtract' ? `Subtract ${kindName(part.shape.type).toLowerCase()}` : kindName(part.shape.type)}
                        on={mask.enabled && part.on}
                        toggled={part.on}
                        selected={isOpen && index === at}
                        onClick={() => choose(mask, index)}
                        onToggle={() =>
                          edit(
                            (one) => ({ ...one, parts: one.parts.map((old, i) => (i === index ? { ...old, on: !old.on } : old)) }),
                            mask.id,
                          )
                        }
                        onRemove={() => session.removePart(mask.id, index)}
                      />
                    ))
                  : null}
              </Fragment>
            );
          })}
        </div>
      ) : null}
    </Section>
  );
}

/** One line of the list: a mask, or a part of one. `on` is whether it has an effect, `toggled` what its own switch says. */
function Row({
  icon: Shape,
  name,
  on,
  toggled = on,
  selected,
  inset = false,
  field,
  more,
  onClick,
  onRename,
  onToggle,
  onRemove,
}: {
  icon: Icon;
  name: string;
  on: boolean;
  toggled?: boolean;
  selected: boolean;
  inset?: boolean;
  field?: ReactNode;
  more?: ReactNode;
  onClick: () => void;
  onRename?: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  return (
    <ListRow
      density="compact"
      actions="always"
      selected={selected}
      onClick={onClick}
      surfaceProps={{ onDoubleClick: onRename }}
      className={cn(inset && 'pl-5')}
    >
      <ListRow.Leading>
        <Shape className={cn('size-icon-sm', !on && 'opacity-50')} />
      </ListRow.Leading>
      <ListRow.Content>
        <Label.sm className={cn('truncate', !on && 'text-tertiary')}>{field ?? name}</Label.sm>
      </ListRow.Content>
      <ListRow.Actions>
        <Button.Icon
          size="sm"
          variant="ghost"
          label={`Remove ${name}`}
          title="Remove"
          className={cn(!selected && 'opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100')}
          onClick={onRemove}
        >
          <Trash />
        </Button.Icon>
        {more}
        <Button.Icon
          size="sm"
          variant="ghost"
          label={`${toggled ? 'Turn off' : 'Turn on'} ${name}`}
          title={toggled ? 'Turn off' : 'Turn on'}
          onClick={onToggle}
        >
          {toggled ? <Eye /> : <EyeSlash />}
        </Button.Icon>
      </ListRow.Actions>
    </ListRow>
  );
}

/** The shape that is open, then what happens inside the mask. */
function OpenMask({ mask }: { mask: Mask }) {
  const store = useStore();
  const { edit, draft, cancel } = useMask();
  const at = useFlux((state) => partOf(state, mask));
  const subject = `${mask.id}/${at}`;
  const setShape =
    (shape: MaskShape): Update =>
    (one) => ({ ...one, parts: one.parts.map((part, i) => (i === at ? { ...part, shape } : part)) });
  const put =
    (key: MaskAdjustmentKey, value: number): Update =>
    (one) => ({ ...one, adjustments: { ...one.adjustments, [key]: value } });
  const reset = () => edit((one) => ({ ...one, invert: false, adjustments: neutralMaskAdjustments() }));
  return (
    <Section id="mask-open" title={mask.name} own={{ changed: mask.invert || Object.values(mask.adjustments).some(Boolean), reset }}>
      <ShapeControls
        key={subject}
        shape={mask.parts[at]!.shape}
        subject={subject}
        onDraft={(shape) => {
          store.set({ showMask: true });
          draft(setShape(shape));
        }}
        onCommit={(shape) => edit(setShape(shape))}
        onCancel={cancel}
      />
      <Checkbox
        label="Invert"
        checked={mask.invert}
        onCheckedChange={(invert) => {
          store.set({ showMask: true });
          edit((one) => ({ ...one, invert }));
        }}
      />
      {maskControls.map(([key, label, min, max, step]) => (
        <ControlSlider
          key={key}
          label={label}
          min={min}
          max={max}
          step={step}
          subject={mask.id}
          value={mask.adjustments[key]}
          // The red layer would hide what the slider does.
          onDraft={(value) => {
            store.set({ showMask: false });
            draft(put(key, value));
          }}
          onCommit={(value) => {
            store.set({ showMask: false });
            edit(put(key, value));
          }}
          onCancel={cancel}
        />
      ))}
    </Section>
  );
}

function ShapeControls({
  shape,
  subject,
  onDraft,
  onCommit,
  onCancel,
}: {
  shape: MaskShape;
  subject: string;
  onDraft: (shape: MaskShape) => void;
  onCommit: (shape: MaskShape) => void;
  onCancel: () => void;
}) {
  const { brush, set, controls } = useBrush();
  if (shape.type === 'brush')
    return (
      <>
        <SegmentedControl
          fill
          label="Brush"
          value={brush.erase ? 'erase' : 'paint'}
          onValueChange={(value) => set({ erase: value === 'erase' })}
        >
          <SegmentedControl.Label value="paint">Paint</SegmentedControl.Label>
          <SegmentedControl.Label value="erase">Erase</SegmentedControl.Label>
        </SegmentedControl>
        <BrushControls {...controls} strength="Flow" />
      </>
    );
  if (shape.type === 'linear') return null;
  const feather = (
    <ControlSlider
      label="Feather"
      min={0}
      max={100}
      step={1}
      start={50}
      value={shape.feather}
      subject={subject}
      onDraft={(value) => onDraft({ ...shape, feather: value })}
      onCommit={(value) => onCommit({ ...shape, feather: value })}
      onCancel={onCancel}
    />
  );
  if (shape.type === 'radial') return feather;
  const range = [Math.round(shape.min * 100), Math.round(shape.max * 100)] as const;
  const put = ([min, max]: readonly [number, number]): MaskShape => ({ ...shape, min: min / 100, max: max / 100 });
  return (
    <>
      <RangeSlider
        label="Brightness"
        value={range}
        min={0}
        max={100}
        startLabel="Darkest"
        endLabel="Brightest"
        onValueChange={(value) => onDraft(put(value))}
        onCommit={(value) => onCommit(put(value))}
        onCancel={onCancel}
      >
        <RangeSlider.Value>
          {range[0]}–{range[1]}
        </RangeSlider.Value>
      </RangeSlider>
      {feather}
    </>
  );
}
