import { AlignBottom, AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignRight, AlignTop, FlipHorizontal, FlipVertical, Lock, LockOpen } from '@phosphor-icons/react';
import { Button, InspectorField, InspectorSection, Select, Toolbar, ArrowCounterClockwise, ArrowUUpLeft } from '@lumacast/ui';
import type { SlideBackgroundFit } from '@lumacast/composition';
import { FieldInput } from '../../components/form/field';
import { parseNumber } from '../../utils/slides';
import type { ShapeInspectorResult } from './use-shape-inspector';
import { FillSection, OutlineSection, ShadowSection } from './style-sections';

// The shape-side sections of an element's panel: where it is, how it blends, and how its box looks. The panel puts
// them around the sections that are about what the element is (Text, Media, Playback), so each is its own piece.

export interface ShapeSectionProps {
  shape: NonNullable<ShapeInspectorResult>;
}

export function TransformSection({ shape: { state, actions } }: ShapeSectionProps) {
  const { elementDraft, locked, lockAspectRatio } = state;
  return (
    <InspectorSection id="transform" disabled={locked}>
      <InspectorSection.Header>Transform</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorSection.Row columns={2}>
          <Toolbar variant="segmented" label="Align horizontally">
            <Toolbar.Button icon variant="ghost" onClick={actions.handleAlignLeft} title="Align left" label="Align left">
              <AlignLeft className="size-icon-md" />
            </Toolbar.Button>
            <Toolbar.Button icon variant="ghost" onClick={actions.handleAlignCenter} title="Align center" label="Align center">
              <AlignCenterHorizontal className="size-icon-md" />
            </Toolbar.Button>
            <Toolbar.Button icon variant="ghost" onClick={actions.handleAlignRight} title="Align right" label="Align right">
              <AlignRight className="size-icon-md" />
            </Toolbar.Button>
          </Toolbar>
          <Toolbar variant="segmented" label="Align vertically">
            <Toolbar.Button icon variant="ghost" onClick={actions.handleAlignTop} title="Align top" label="Align top">
              <AlignTop className="size-icon-md" />
            </Toolbar.Button>
            <Toolbar.Button icon variant="ghost" onClick={actions.handleAlignMiddle} title="Align middle" label="Align middle">
              <AlignCenterVertical className="size-icon-md" />
            </Toolbar.Button>
            <Toolbar.Button icon variant="ghost" onClick={actions.handleAlignBottom} title="Align bottom" label="Align bottom">
              <AlignBottom className="size-icon-md" />
            </Toolbar.Button>
          </Toolbar>
        </InspectorSection.Row>
        <InspectorSection.Row columns={2}>
          <FieldInput type="number" prefix="X" ariaLabel="X" value={Math.round(elementDraft.x)} onChange={actions.handleXChange} />
          <FieldInput type="number" prefix="Y" ariaLabel="Y" value={Math.round(elementDraft.y)} onChange={actions.handleYChange} />
        </InspectorSection.Row>
        <InspectorSection.Row>
          <FieldInput type="number" prefix="W" ariaLabel="Width" className="min-w-0 flex-1" value={Math.round(elementDraft.width)} onChange={actions.handleWChange} />
          <FieldInput type="number" prefix="H" ariaLabel="Height" className="min-w-0 flex-1" value={Math.round(elementDraft.height)} onChange={actions.handleHChange} />
          <Button.Icon
            variant="ghost"
            size="md"
            onClick={actions.handleToggleLockAspectRatio}
            pressed={lockAspectRatio}
            title="Lock aspect ratio"
            label="Lock aspect ratio"
          >
            {lockAspectRatio ? <Lock /> : <LockOpen />}
          </Button.Icon>
        </InspectorSection.Row>
        <InspectorSection.Row columns={2}>
          <FieldInput
            type="number"
            prefix={<ArrowCounterClockwise className="size-icon-md" />}
            suffix="°"
            ariaLabel="Rotation"
            value={Math.round(elementDraft.rotation)}
            onChange={actions.handleRotationChange}
          />
          <Toolbar variant="segmented" label="Rotation and flip">
            <Toolbar.Button icon variant="ghost" onClick={actions.handleResetRotation} title="Reset rotation" label="Reset rotation">
              <ArrowUUpLeft className="size-icon-md" />
            </Toolbar.Button>
            <Toolbar.Button icon variant="ghost" onClick={actions.handleFlipX} title="Flip horizontally" label="Flip horizontally">
              <FlipHorizontal className="size-icon-md" />
            </Toolbar.Button>
            <Toolbar.Button icon variant="ghost" onClick={actions.handleFlipY} title="Flip vertically" label="Flip vertically">
              <FlipVertical className="size-icon-md" />
            </Toolbar.Button>
          </Toolbar>
        </InspectorSection.Row>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

export function AppearanceSection({ shape: { state, actions } }: ShapeSectionProps) {
  const { elementDraft, visual, locked } = state;
  return (
    <InspectorSection id="appearance" disabled={locked}>
      <InspectorSection.Header>Appearance</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorSection.Row columns={2}>
          <FieldInput type="number" prefix="Opacity" suffix="%" ariaLabel="Opacity" value={Math.round(elementDraft.opacity * 100)} onChange={actions.handleOpacityChange} min={0} max={100} step={1} />
          <FieldInput
            type="number"
            prefix="Radius"
            suffix="px"
            ariaLabel="Radius"
            value={Math.round(visual.borderRadius)}
            onChange={(value) => { actions.updateVisual({ borderRadius: Math.max(0, parseNumber(value, visual.borderRadius)) }); }}
            min={0}
            step={1}
          />
        </InspectorSection.Row>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

/** An image's Fit. A video keeps its own, with its playback. */
export function ImageMediaSection({ shape: { state, actions } }: ShapeSectionProps) {
  if (!state.mediaFit) return null;
  return (
    <InspectorSection id="media" disabled={state.locked}>
      <InspectorSection.Header>Media</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Fit">
          <Select value={state.mediaFit} onValueChange={(value) => actions.handleMediaFitChange(value as SlideBackgroundFit)} className="w-full">
            <Select.Option value="cover">Cover</Select.Option>
            <Select.Option value="contain">Contain</Select.Option>
            <Select.Option value="fill">Fill / Stretch</Select.Option>
          </Select>
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

/** The element's own Fill, Outline and Drop shadow. A text element's are its box's: the letters' come from the text inspector. */
export function ShapeStyleSections({ shape: { state, actions } }: ShapeSectionProps) {
  const { visual, locked, styleLabelPrefix } = state;
  const isBox = styleLabelPrefix !== '';
  return (
    <>
      <FillSection
        title={isBox ? 'Box fill' : 'Fill'}
        enabled={visual.fillEnabled}
        color={visual.fillColor}
        disabled={locked}
        onEnabledChange={actions.handleFillToggle}
        onColorChange={actions.handleFillColorChange}
      />
      <OutlineSection title={isBox ? 'Box outline' : 'Outline'} value={visual} disabled={locked} onChange={actions.updateVisual} />
      <ShadowSection title={isBox ? 'Box shadow' : 'Drop shadow'} value={visual} disabled={locked} onChange={actions.updateVisual} />
    </>
  );
}
