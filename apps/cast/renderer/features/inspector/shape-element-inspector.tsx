import { useId } from 'react';
import { cn, Checkbox, ColorField, EmptyState, Label, Select, Field } from '@lumacast/ui';
import { FieldIcon, FieldInput } from '../../components/form/field';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal,
  AlignEndVertical, AlignStartHorizontal, AlignStartVertical,
  Eye, FlipHorizontal2, Lock, MoveHorizontal, MoveVertical,
  RotateCcw, RulerDimensionLine, Square,
  Sun, Undo2, Unlock,
} from 'lucide-react';
import { IconGroup } from '@renderer/components/icon-group';
import { useShapeInspector } from './use-shape-inspector';
import { Section } from '../../components/layout/inspector-section';
import type { SlideBackgroundFit, StrokePosition } from '@lumacast/composition';
import { parseNumber } from '@renderer/utils/slides';

export function ShapeElementInspector() {
  const fillLabelId = useId();
  const strokeLabelId = useId();
  const shadowLabelId = useId();
  const result = useShapeInspector();

  if (!result) {
    return <EmptyState.Root fill><EmptyState.Title>Select an object to edit shape properties.</EmptyState.Title></EmptyState.Root>;
  }

  const { state, actions } = result;
  const { elementDraft, visual, styleLabelPrefix, locked, lockAspectRatio, mediaFit, isMultiSelection } = state;
  const {
    handleXChange, handleYChange, handleWChange, handleHChange,
    handleRotationChange, handleOpacityChange, handleResetRotation, handleToggleLockAspectRatio,
    handleAlignLeft, handleAlignCenter, handleAlignRight,
    handleAlignTop, handleAlignMiddle, handleAlignBottom,
    handleFlipX, handleFlipY, handleFillToggle, handleFillColorChange, handleMediaFitChange,
    updateVisual,
  } = actions;

  return (
    <fieldset className={cn('m-0 min-w-0 border-0 p-0', locked && 'opacity-50')} disabled={locked}>
      <Section.Root>
        <Section.Header>
          <Label.xs>{isMultiSelection ? 'Align Selection' : 'Position'}</Label.xs>
        </Section.Header>
        <Section.Body>
          <Section.Row>
            <IconGroup.Root fill>
              <IconGroup.Item onClick={handleAlignLeft} title="Align left" aria-label="Align left">
                <AlignStartVertical className="size-4" />
              </IconGroup.Item>
              <IconGroup.Item onClick={handleAlignCenter} title="Align center" aria-label="Align center">
                <AlignCenterVertical className="size-4" />
              </IconGroup.Item>
              <IconGroup.Item onClick={handleAlignRight} title="Align right" aria-label="Align right">
                <AlignEndVertical className="size-4" />
              </IconGroup.Item>
            </IconGroup.Root>
            <IconGroup.Root fill>
              <IconGroup.Item onClick={handleAlignTop} title="Align top" aria-label="Align top">
                <AlignStartHorizontal className="size-4" />
              </IconGroup.Item>
              <IconGroup.Item onClick={handleAlignMiddle} title="Align middle" aria-label="Align middle">
                <AlignCenterHorizontal className="size-4" />
              </IconGroup.Item>
              <IconGroup.Item onClick={handleAlignBottom} title="Align bottom" aria-label="Align bottom">
                <AlignEndHorizontal className="size-4" />
              </IconGroup.Item>
            </IconGroup.Root>
          </Section.Row>
          <Section.Row>
            <FieldInput type="number" value={Math.round(elementDraft.x)} onChange={handleXChange}>
              <FieldIcon><MoveHorizontal size={14} /></FieldIcon>
            </FieldInput>
            <FieldInput type="number" value={Math.round(elementDraft.y)} onChange={handleYChange}>
              <FieldIcon><MoveVertical size={14} /></FieldIcon>
            </FieldInput>
          </Section.Row>
          <Section.Row>
            <FieldInput type="number" value={Math.round(elementDraft.rotation)} onChange={handleRotationChange}>
              <FieldIcon><RotateCcw size={14} /></FieldIcon>
            </FieldInput>
            <IconGroup.Root fill>
              <IconGroup.Item onClick={handleResetRotation} title="Reset rotation" aria-label="Reset rotation">
                <Undo2 className="size-4" />
              </IconGroup.Item>
              <IconGroup.Item onClick={handleFlipX} title="Flip horizontal" aria-label="Flip horizontal">
                <FlipHorizontal2 className="size-4" />
              </IconGroup.Item>
              <IconGroup.Item onClick={handleFlipY} title="Flip vertical" aria-label="Flip vertical">
                <FlipHorizontal2 className="size-4 rotate-90" />
              </IconGroup.Item>
            </IconGroup.Root>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.xs>Layout</Label.xs>
        </Section.Header>
        <Section.Body>
          <Section.Row>
            <FieldInput type="number" value={Math.round(elementDraft.width)} onChange={handleWChange}>
              <FieldIcon><MoveHorizontal size={14} /></FieldIcon>
            </FieldInput>
            <FieldInput type="number" value={Math.round(elementDraft.height)} onChange={handleHChange}>
              <FieldIcon><MoveVertical size={14} /></FieldIcon>
            </FieldInput>
            <IconGroup.Root>
              <IconGroup.Item
                onClick={handleToggleLockAspectRatio}
                active={lockAspectRatio}
                aria-pressed={lockAspectRatio}
                title="Lock aspect ratio"
                aria-label="Lock aspect ratio"
              >
                {lockAspectRatio ? <Lock className="size-4" /> : <Unlock className="size-4" />}
              </IconGroup.Item>
            </IconGroup.Root>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      {mediaFit ? (
        <Section.Root>
          <Section.Header>
            <Label.xs>Media</Label.xs>
          </Section.Header>
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Image fit</Field.Label>
                <Select
                  value={mediaFit}
                  onValueChange={(value) => handleMediaFitChange(value as SlideBackgroundFit)}
                  options={[{ value: 'cover' satisfies SlideBackgroundFit, label: 'Cover' }, { value: 'contain' satisfies SlideBackgroundFit, label: 'Contain' }, { value: 'fill' satisfies SlideBackgroundFit, label: 'Fill / Stretch' }]}
                  className="w-full"
                />
              </Field>
            </Section.Row>
          </Section.Body>
        </Section.Root>
      ) : null}

      <Section.Root>
        <Section.Header>
          <Label.xs>Appearance</Label.xs>
        </Section.Header>
        <Section.Body>
          <Section.Row>
            <FieldInput type="number" value={Math.round(elementDraft.opacity * 100)} onChange={handleOpacityChange} min={0} max={100} step={1}>
              <FieldIcon><Eye size={14} /></FieldIcon>
            </FieldInput>
            <FieldInput
              type="number"
              value={Math.round(visual.borderRadius)}
              onChange={(value: string) => { updateVisual({ borderRadius: Math.max(0, parseNumber(value, visual.borderRadius)) }); }}
              min={0}
              step={1}
            >
              <FieldIcon><Square size={14} /></FieldIcon>
            </FieldInput>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.xs id={fillLabelId}>{`${styleLabelPrefix}Fill`}</Label.xs>
          <Checkbox className='ml-auto' aria-labelledby={fillLabelId} checked={visual.fillEnabled} onCheckedChange={handleFillToggle} />
        </Section.Header>
        {visual.fillEnabled ? (
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Fill color</Field.Label>
                <ColorField value={visual.fillColor} onValueChange={handleFillColorChange} />
              </Field>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.xs id={strokeLabelId}>Text Stroke</Label.xs>
          <Checkbox className='ml-auto' aria-labelledby={strokeLabelId} checked={visual.strokeEnabled} onCheckedChange={(enabled) => updateVisual({ strokeEnabled: enabled })} />
        </Section.Header>
        {visual.strokeEnabled ? (
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Stroke color</Field.Label>
                <ColorField
                  value={visual.strokeColor}
                  onValueChange={(value: string) => { updateVisual({ strokeColor: value }); }}
                />
              </Field>
            </Section.Row>
            <Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Stroke position</Field.Label>
                <Select
                  value={visual.strokePosition}
                  onValueChange={(value: string) => { updateVisual({ strokePosition: value as StrokePosition }); }}
                  options={[{ value: 'inside' satisfies StrokePosition, label: 'Inside' }, { value: 'center' satisfies StrokePosition, label: 'Center' }, { value: 'outside' satisfies StrokePosition, label: 'Outside' }]}
                  className="w-full"
                />
              </Field>
              <FieldInput type="number" value={visual.strokeWidth} onChange={(value: string) => { updateVisual({ strokeWidth: Math.max(0, parseNumber(value, visual.strokeWidth)) }); }}>
                <FieldIcon><RulerDimensionLine size={14} /></FieldIcon>
              </FieldInput>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.xs id={shadowLabelId}>Text Shadow</Label.xs>
          <Checkbox className='ml-auto' aria-labelledby={shadowLabelId} checked={visual.shadowEnabled} onCheckedChange={(enabled) => updateVisual({ shadowEnabled: enabled })} />
        </Section.Header>
        {visual.shadowEnabled ? (
          <Section.Body>
            <Section.Row>
              <FieldInput type="number" value={visual.shadowOffsetX} onChange={(value: string) => { updateVisual({ shadowOffsetX: parseNumber(value, visual.shadowOffsetX) }); }}>
                <FieldIcon><MoveHorizontal size={14} /></FieldIcon>
              </FieldInput>
              <FieldInput type="number" value={visual.shadowOffsetY} onChange={(value: string) => { updateVisual({ shadowOffsetY: parseNumber(value, visual.shadowOffsetY) }); }}>
                <FieldIcon><MoveVertical size={14} /></FieldIcon>
              </FieldInput>
            </Section.Row>
            <Section.Row>
              <FieldInput type="number" value={visual.shadowBlur} onChange={(value: string) => { updateVisual({ shadowBlur: Math.max(0, parseNumber(value, visual.shadowBlur)) }); }}>
                <FieldIcon><Sun size={14} /></FieldIcon>
              </FieldInput>
            </Section.Row>
            <Section.Row>
              <Field labelPlacement="hidden">
                <Field.Label>Shadow color</Field.Label>
                <ColorField
                  value={visual.shadowColor}
                  onValueChange={(value: string) => { updateVisual({ shadowColor: value }); }}
                />
              </Field>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>
    </fieldset>
  );
}
