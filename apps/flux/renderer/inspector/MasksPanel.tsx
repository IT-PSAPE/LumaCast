import { maskControls, outputToImage, type Mask, type MaskAdjustmentKey, type MaskShape } from '@lumacast/photo-model';
import { Button, Checkbox, cn, DropdownMenu, InlineRenameInput, InspectorSections, Label, ListRow, Plus, RangeSlider, SegmentedControl } from '@lumacast/ui';
import { Circle, Eye, EyeSlash, Gradient, PaintBrush, Sun, Trash, type Icon } from '@phosphor-icons/react';
import { useState } from 'react';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { activePhoto, activeRecipe, partOf } from '../state/view';
import { BrushControls, useBrush } from './BrushControls';
import { ControlSlider } from './ControlSlider';
import { kindName, KINDS, MOST_MASKS, MOST_PARTS, newMask, newShape, type Kind } from './masks';
import { Section } from './Section';

const MASKS = ['masks'] as const, NO_MASKS: readonly Mask[] = [];
const ICONS: Record<Kind, Icon> = { linear: Gradient, radial: Circle, brush: PaintBrush, luminance: Sun };
type Update = (mask: Mask) => Mask;

/** Changes the open mask of the open photo. */
function useMask() {
  const session = useSession(), active = useFlux((state) => state.active), chosen = useFlux((state) => state.mask);
  const mask = useFlux((state) => (state.mask ? activeRecipe(state)?.masks.find(({ id }) => id === state.mask) : undefined));
  const ids = active ? [active] : [];
  const on = (id: string | null, update: Update) => (_photo: unknown, recipe: { masks: Mask[] }) => ({ masks: recipe.masks.map((one) => (one.id === id ? update(one) : one)) });
  return {
    mask, ids,
    draft: (update: Update) => session.draft(on(chosen, update), ids),
    edit: (update: Update, id = chosen) => void session.edit(on(id, update), ids),
    cancel: session.cancelDraft,
  };
}

export function MasksPanel() {
  return <InspectorSections storageKey="lumaflux.sections">
    <MaskList />
    <Area />
    <Effect />
  </InspectorSections>;
}

function MaskList() {
  const store = useStore(), session = useSession(), photo = useFlux(activePhoto), recipe = useFlux(activeRecipe);
  const { ids, edit } = useMask(), chosen = useFlux((state) => state.mask), [renaming, setRenaming] = useState<string | null>(null);
  const masks = recipe?.masks ?? NO_MASKS;
  function add(kind: Kind) {
    if (!photo || !recipe) return;
    const mask = newMask(kind, outputToImage([0.5, 0.5], photo, recipe), masks);
    store.set({ mask: mask.id, showMask: true });
    void session.edit((_photo, now) => ({ masks: [...now.masks, mask] }), ids);
  }
  function remove(id: string) {
    if (id === chosen) store.set({ mask: null });
    void session.edit((_photo, now) => ({ masks: now.masks.filter((mask) => mask.id !== id) }), ids);
  }
  return <Section id="masks" title="Masks" keys={MASKS}>
    <div role="group" aria-label="Add a mask" className="grid grid-cols-2 gap-1">
      {KINDS.map(([kind, label]) => <Button key={kind} title={`Add ${label.toLowerCase()} mask`} className="justify-start" disabled={masks.length >= MOST_MASKS} onClick={() => add(kind)}><Plus className="size-button-glyph text-tertiary" />{label}</Button>)}
    </div>
    {masks.length ? <div className="-mx-2 flex flex-col">
      {masks.map((mask) => { const Shape = ICONS[mask.parts[0]!.shape.type]; return <ListRow key={mask.id} density="compact" actions="always" selected={mask.id === chosen}
        onClick={() => store.set({ mask: mask.id, ...(mask.id === chosen ? {} : { showMask: true }) })} surfaceProps={{ onDoubleClick: () => setRenaming(mask.id) }}>
        <ListRow.Leading><Shape className={cn('size-icon-sm', !mask.enabled && 'opacity-50')} /></ListRow.Leading>
        <ListRow.Content><Label.sm className={cn('truncate', !mask.enabled && 'text-tertiary')}>{renaming === mask.id
          ? <InlineRenameInput value={mask.name} label="Mask name" maxLength={80} onCancel={() => setRenaming(null)} onCommit={(name) => { setRenaming(null); if (name && name !== mask.name) edit((one) => ({ ...one, name }), mask.id); }} />
          : mask.name}</Label.sm></ListRow.Content>
        <ListRow.Actions>
          <Button.Icon size="sm" variant="ghost" label={mask.enabled ? `Turn ${mask.name} off` : `Turn ${mask.name} on`} title={mask.enabled ? 'Turn off' : 'Turn on'} onClick={() => edit((one) => ({ ...one, enabled: !one.enabled }), mask.id)}>{mask.enabled ? <Eye /> : <EyeSlash />}</Button.Icon>
          <Button.Icon size="sm" variant="ghost" label={`Remove ${mask.name}`} title="Remove" onClick={() => remove(mask.id)}><Trash /></Button.Icon>
        </ListRow.Actions>
      </ListRow>; })}
    </div> : null}
  </Section>;
}

/** What the open mask covers: its parts, in order. One of them is open, here and on the stage. */
function Area() {
  const store = useStore(), photo = useFlux(activePhoto), recipe = useFlux(activeRecipe), show = useFlux((state) => state.showMask);
  const { mask, edit, draft, cancel } = useMask();
  const at = useFlux((state) => (mask ? partOf(state, mask) : 0)), open = mask?.parts[at];
  const choose = (index: number) => { if (mask) store.set({ part: { mask: mask.id, index: Math.max(0, index) }, showMask: true }); };
  function add(kind: Kind, op: 'add' | 'subtract') {
    if (!photo || !recipe) return;
    const shape = newShape(kind, outputToImage([0.5, 0.5], photo, recipe));
    choose(mask?.parts.length ?? 0);
    edit((one) => ({ ...one, parts: [...one.parts, { op, shape }] }));
  }
  function remove(index: number) {
    if (index <= at) choose(at - 1);
    edit((one) => ({ ...one, parts: one.parts.filter((_, i) => i !== index).map((left, i) => (i ? left : { ...left, op: 'add' })) }));
  }
  const full = !mask || mask.parts.length >= MOST_PARTS;
  const setShape = (index: number, shape: MaskShape): Update => (one) => ({ ...one, parts: one.parts.map((part, i) => (i === index ? { ...part, shape } : part)) });
  const entries = (op: 'add' | 'subtract') => KINDS.map(([id, label]) => ({ id, label, onSelect: () => add(id, op) }));
  return <Section id="mask-area" title="Area" own={{ changed: Boolean(mask?.invert), reset: () => edit((one) => ({ ...one, invert: false })) }}>
    <div className="grid grid-cols-2 gap-1">
      <DropdownMenu label="Add to the area" disabled={full} trigger={<Button fullWidth disabled={full}><Plus className="size-button-glyph" />Add</Button>} entries={entries('add')} />
      <DropdownMenu label="Take from the area" align="end" disabled={full} trigger={<Button fullWidth disabled={full}>Subtract</Button>} entries={entries('subtract')} />
    </div>
    {mask && mask.parts.length > 1 ? <div className="-mx-2 flex flex-col">
      {mask.parts.map((part, index) => { const name = kindName(part.shape.type), Shape = ICONS[part.shape.type]; return <ListRow key={index} density="compact" actions="always" selected={index === at} onClick={() => choose(index)}>
        <ListRow.Leading><Shape className="size-icon-sm" /></ListRow.Leading>
        <ListRow.Content><Label.sm className="truncate">{part.op === 'subtract' ? `Subtract ${name.toLowerCase()}` : name}</Label.sm></ListRow.Content>
        <ListRow.Actions><Button.Icon size="sm" variant="ghost" label={`Remove ${name}`} title="Remove" onClick={() => remove(index)}><Trash /></Button.Icon></ListRow.Actions>
      </ListRow>; })}
    </div> : null}
    {mask && open ? <ShapeControls key={`${mask.id}/${at}`} shape={open.shape} subject={`${mask.id}/${at}`} onDraft={(shape) => { store.set({ showMask: true }); draft(setShape(at, shape)); }} onCommit={(shape) => edit(setShape(at, shape))} onCancel={cancel} /> : null}
    <div className="grid grid-cols-2 gap-1">
      <Checkbox label="Invert" disabled={!mask} checked={mask?.invert ?? false} onCheckedChange={(invert) => { store.set({ showMask: true }); edit((one) => ({ ...one, invert })); }} />
      <Checkbox label="Show (O)" disabled={!mask} checked={Boolean(mask) && show} onCheckedChange={(showMask) => store.set({ showMask })} />
    </div>
  </Section>;
}

function ShapeControls({ shape, subject, onDraft, onCommit, onCancel }: { shape: MaskShape; subject: string; onDraft: (shape: MaskShape) => void; onCommit: (shape: MaskShape) => void; onCancel: () => void }) {
  const { brush, set, controls } = useBrush();
  if (shape.type === 'brush') return <>
    <SegmentedControl fill label="Brush" value={brush.erase ? 'erase' : 'paint'} onValueChange={(value) => set({ erase: value === 'erase' })}>
      <SegmentedControl.Label value="paint">Paint</SegmentedControl.Label>
      <SegmentedControl.Label value="erase">Erase</SegmentedControl.Label>
    </SegmentedControl>
    <BrushControls {...controls} strength="Flow" />
  </>;
  if (shape.type === 'linear') return null;
  const feather = <ControlSlider label="Feather" min={0} max={100} step={1} start={50} value={shape.feather} subject={subject} onDraft={(value) => onDraft({ ...shape, feather: value })} onCommit={(value) => onCommit({ ...shape, feather: value })} onCancel={onCancel} />;
  if (shape.type === 'radial') return feather;
  const range = [Math.round(shape.min * 100), Math.round(shape.max * 100)] as const;
  const put = ([min, max]: readonly [number, number]): MaskShape => ({ ...shape, min: min / 100, max: max / 100 });
  return <>
    <RangeSlider size="sm" label="Brightness" value={range} min={0} max={100} startLabel="Darkest" endLabel="Brightest" onValueChange={(value) => onDraft(put(value))} onCommit={(value) => onCommit(put(value))} onCancel={onCancel}>
      <RangeSlider.Value>{range[0]}–{range[1]}</RangeSlider.Value>
    </RangeSlider>
    {feather}
  </>;
}

/** What happens inside the open mask. */
function Effect() {
  const store = useStore(), { mask, edit, draft, cancel } = useMask();
  const put = (key: MaskAdjustmentKey, value: number): Update => (one) => ({ ...one, adjustments: { ...one.adjustments, [key]: value } });
  const changed = mask ? Object.values(mask.adjustments).some(Boolean) : false;
  const reset = () => edit((one) => ({ ...one, adjustments: Object.fromEntries(maskControls.map(([key]) => [key, 0])) as Mask['adjustments'] }));
  return <Section id="mask-effect" title="Effect" own={{ changed, reset }}>
    {maskControls.map(([key, label, min, max, step]) => <ControlSlider key={key} label={label} min={min} max={max} step={step} disabled={!mask} subject={mask?.id ?? ''} value={mask?.adjustments[key] ?? 0}
      // The red layer would hide what the slider does.
      onDraft={(value) => { store.set({ showMask: false }); draft(put(key, value)); }} onCommit={(value) => { store.set({ showMask: false }); edit(put(key, value)); }} onCancel={cancel} />)}
  </Section>;
}
