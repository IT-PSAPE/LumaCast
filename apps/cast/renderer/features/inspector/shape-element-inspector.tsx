import { AlignBottom, AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignRight, AlignTop, Eye, FlipHorizontal, Lock, LockOpen, Ruler, Square, Sun } from '@phosphor-icons/react';
import { useId } from 'react';
import { Button, cn, Checkbox, ColorField, EmptyState, Label, Select, Field, Toolbar, ArrowCounterClockwise, ArrowUUpLeft, ArrowsHorizontal, ArrowsVertical } from '@lumacast/ui';
import { FieldIcon, FieldInput } from '../../components/form/field';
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
          <Label.sm>{isMultiSelection ? 'Align Selection' : 'Position'}</Label.sm>
        </Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <Toolbar variant="segmented" label="Align horizontally">
              <Toolbar.Button icon variant="ghost" onClick={handleAlignLeft} title="Align left" label="Align left">
                <AlignLeft className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" onClick={handleAlignCenter} title="Align center" label="Align center">
                <AlignCenterHorizontal className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" onClick={handleAlignRight} title="Align right" label="Align right">
                <AlignRight className="size-icon-md" />
              </Toolbar.Button>
            </Toolbar>
            <Toolbar variant="segmented" label="Align vertically">
              <Toolbar.Button icon variant="ghost" onClick={handleAlignTop} title="Align top" label="Align top">
                <AlignTop className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" onClick={handleAlignMiddle} title="Align middle" label="Align middle">
                <AlignCenterVertical className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" onClick={handleAlignBottom} title="Align bottom" label="Align bottom">
                <AlignBottom className="size-icon-md" />
              </Toolbar.Button>
            </Toolbar>
          </Section.Row>
          <Section.Row columns={2}>
            <FieldInput type="number" value={Math.round(elementDraft.x)} onChange={handleXChange}>
              <FieldIcon><ArrowsHorizontal className="size-icon-md" /></FieldIcon>
            </FieldInput>
            <FieldInput type="number" value={Math.round(elementDraft.y)} onChange={handleYChange}>
              <FieldIcon><ArrowsVertical className="size-icon-md" /></FieldIcon>
            </FieldInput>
          </Section.Row>
          <Section.Row columns={2}>
            <FieldInput type="number" value={Math.round(elementDraft.rotation)} onChange={handleRotationChange}>
              <FieldIcon><ArrowCounterClockwise className="size-icon-md" /></FieldIcon>
            </FieldInput>
            <Toolbar variant="segmented" label="Rotation and flip">
              <Toolbar.Button icon variant="ghost" onClick={handleResetRotation} title="Reset rotation" label="Reset rotation">
                <ArrowUUpLeft className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" onClick={handleFlipX} title="Flip horizontal" label="Flip horizontal">
                <FlipHorizontal className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" onClick={handleFlipY} title="Flip vertical" label="Flip vertical">
                <FlipHorizontal className="size-icon-md rotate-90" />
              </Toolbar.Button>
            </Toolbar>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm>Layout</Label.sm>
        </Section.Header>
        <Section.Body>
          <Section.Row>
            <FieldInput type="number" value={Math.round(elementDraft.width)} onChange={handleWChange}>
              <FieldIcon><ArrowsHorizontal className="size-icon-md" /></FieldIcon>
            </FieldInput>
            <FieldInput type="number" value={Math.round(elementDraft.height)} onChange={handleHChange}>
              <FieldIcon><ArrowsVertical className="size-icon-md" /></FieldIcon>
            </FieldInput>
            <Button.Icon
              variant="ghost"
              onClick={handleToggleLockAspectRatio}
              pressed={lockAspectRatio}
              title="Lock aspect ratio"
              label="Lock aspect ratio"
            >
              {lockAspectRatio ? <Lock /> : <LockOpen />}
            </Button.Icon>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      {mediaFit ? (
        <Section.Root>
          <Section.Header>
            <Label.sm>Media</Label.sm>
          </Section.Header>
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden" className="flex-1">
                <Field.Label>Image fit</Field.Label>
                <Select
                  value={mediaFit}
                  onValueChange={(value) => handleMediaFitChange(value as SlideBackgroundFit)}
                  className="w-full"
                >
                  <Select.Option value="cover">Cover</Select.Option>
                  <Select.Option value="contain">Contain</Select.Option>
                  <Select.Option value="fill">Fill / Stretch</Select.Option>
                </Select>
              </Field>
            </Section.Row>
          </Section.Body>
        </Section.Root>
      ) : null}

      <Section.Root>
        <Section.Header>
          <Label.sm>Appearance</Label.sm>
        </Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <FieldInput type="number" value={Math.round(elementDraft.opacity * 100)} onChange={handleOpacityChange} min={0} max={100} step={1}>
              <FieldIcon><Eye className="size-icon-md" /></FieldIcon>
            </FieldInput>
            <FieldInput
              type="number"
              value={Math.round(visual.borderRadius)}
              onChange={(value: string) => { updateVisual({ borderRadius: Math.max(0, parseNumber(value, visual.borderRadius)) }); }}
              min={0}
              step={1}
            >
              <FieldIcon><Square className="size-icon-md" /></FieldIcon>
            </FieldInput>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm id={fillLabelId}>{`${styleLabelPrefix}Fill`}</Label.sm>
          <Checkbox className='ml-auto' aria-labelledby={fillLabelId} checked={visual.fillEnabled} onCheckedChange={handleFillToggle} />
        </Section.Header>
        {visual.fillEnabled ? (
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden" className="flex-1">
                <Field.Label>Fill color</Field.Label>
                <ColorField value={visual.fillColor} onValueChange={handleFillColorChange} />
              </Field>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm id={strokeLabelId}>Text Stroke</Label.sm>
          <Checkbox className='ml-auto' aria-labelledby={strokeLabelId} checked={visual.strokeEnabled} onCheckedChange={(enabled) => updateVisual({ strokeEnabled: enabled })} />
        </Section.Header>
        {visual.strokeEnabled ? (
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden" className="flex-1">
                <Field.Label>Stroke color</Field.Label>
                <ColorField
                  value={visual.strokeColor}
                  onValueChange={(value: string) => { updateVisual({ strokeColor: value }); }}
                />
              </Field>
            </Section.Row>
            <Section.Row columns={2}>
              <Field labelPlacement="hidden">
                <Field.Label>Stroke position</Field.Label>
                <Select
                  value={visual.strokePosition}
                  onValueChange={(value: string) => { updateVisual({ strokePosition: value as StrokePosition }); }}
                  className="w-full"
                >
                  <Select.Option value="inside">Inside</Select.Option>
                  <Select.Option value="center">Center</Select.Option>
                  <Select.Option value="outside">Outside</Select.Option>
                </Select>
              </Field>
              <FieldInput type="number" value={visual.strokeWidth} onChange={(value: string) => { updateVisual({ strokeWidth: Math.max(0, parseNumber(value, visual.strokeWidth)) }); }}>
                <FieldIcon><Ruler className="size-icon-md" /></FieldIcon>
              </FieldInput>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm id={shadowLabelId}>Text Shadow</Label.sm>
          <Checkbox className='ml-auto' aria-labelledby={shadowLabelId} checked={visual.shadowEnabled} onCheckedChange={(enabled) => updateVisual({ shadowEnabled: enabled })} />
        </Section.Header>
        {visual.shadowEnabled ? (
          <Section.Body>
            <Section.Row columns={2}>
              <FieldInput type="number" value={visual.shadowOffsetX} onChange={(value: string) => { updateVisual({ shadowOffsetX: parseNumber(value, visual.shadowOffsetX) }); }}>
                <FieldIcon><ArrowsHorizontal className="size-icon-md" /></FieldIcon>
              </FieldInput>
              <FieldInput type="number" value={visual.shadowOffsetY} onChange={(value: string) => { updateVisual({ shadowOffsetY: parseNumber(value, visual.shadowOffsetY) }); }}>
                <FieldIcon><ArrowsVertical className="size-icon-md" /></FieldIcon>
              </FieldInput>
            </Section.Row>
            <Section.Row columns={2}>
              <FieldInput type="number" value={visual.shadowBlur} onChange={(value: string) => { updateVisual({ shadowBlur: Math.max(0, parseNumber(value, visual.shadowBlur)) }); }}>
                <FieldIcon><Sun className="size-icon-md" /></FieldIcon>
              </FieldInput>
            </Section.Row>
            <Section.Row>
              <Field labelPlacement="hidden" className="flex-1">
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
