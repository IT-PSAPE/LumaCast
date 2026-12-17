import { AlignBottomSimple, AlignCenterVerticalSimple, AlignTopSimple } from '@phosphor-icons/react';
import { Checkbox, ColorField, Field, InspectorField, InspectorSection, SegmentedControl, Select, Textarea, ToggleGroup, TextAlignCenter, TextAlignJustify, TextAlignLeft, TextAlignRight, TextB, TextItalic, TextStrikethrough, TextUnderline } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { OutlineSection, ShadowSection } from './style-sections';
import { useTextInspector } from './use-text-inspector';

const FONT_WEIGHTS = ['100', '200', '300', '400', '500', '600', '700', '800', '900'];

/** The Text section: what the text says and how its letters are set. */
export function TextContentSection() {
  const result = useTextInspector();
  if (!result) return null;

  const { state, actions } = result;
  const { textPayload, formatting, textVisual, activeFormattingStyles, fontOptions } = state;
  const locked = Boolean(textPayload.locked);

  return (
    <InspectorSection id="text" disabled={locked}>
      <InspectorSection.Header>Text</InspectorSection.Header>
      <InspectorSection.Body>
        <Textarea aria-label="Text content" value={textPayload.text} onValueChange={actions.handleTextChange} />
        <InspectorSection.Row columns={2}>
          <Field labelPlacement="hidden">
            <Field.Label>Font family</Field.Label>
            <Select value={formatting.fontFamily} onValueChange={actions.handleFontFamilyChange} className="w-full">
              {fontOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
          <Field labelPlacement="hidden">
            <Field.Label>Font weight</Field.Label>
            <Select value={formatting.weight} onValueChange={actions.handleWeightChange} className="w-full">
              {(FONT_WEIGHTS.includes(formatting.weight) ? FONT_WEIGHTS : [formatting.weight, ...FONT_WEIGHTS]).map((weight) => <Select.Option key={weight} value={weight}>{weight}</Select.Option>)}
            </Select>
          </Field>
        </InspectorSection.Row>
        <InspectorSection.Row columns={2}>
          {formatting.autoFit ? (
            <FieldInput type="number" prefix="Max" suffix="px" ariaLabel="Maximum font size" value={formatting.autoFitMaxFontSize} onChange={actions.handleMaxFontSizeChange} />
          ) : (
            <FieldInput type="number" prefix="Size" suffix="px" ariaLabel="Font size" value={formatting.fontSize} onChange={actions.handleFontSizeChange} />
          )}
          <FieldInput type="number" prefix="Line" ariaLabel="Line height" value={formatting.lineHeight} onChange={actions.handleLineHeightChange} />
        </InspectorSection.Row>
        <InspectorSection.Row columns={2}>
          <FieldInput type="number" prefix="Spacing" suffix="px" ariaLabel="Letter spacing" value={formatting.letterSpacing} onChange={actions.handleLetterSpacingChange} step={0.5} />
          <Checkbox label="Auto-fit" disabled={locked} checked={formatting.autoFit} onCheckedChange={actions.handleAutoFitToggle} />
        </InspectorSection.Row>
        <ToggleGroup fill aria-label="Text formatting" value={activeFormattingStyles} onValueChange={actions.handleTextStyleToggle}>
          <ToggleGroup.Icon value="bold" label="Bold">
            <TextB className="size-icon-md" />
          </ToggleGroup.Icon>
          <ToggleGroup.Icon value="italic" label="Italic">
            <TextItalic className="size-icon-md" />
          </ToggleGroup.Icon>
          <ToggleGroup.Icon value="underline" label="Underline">
            <TextUnderline className="size-icon-md" />
          </ToggleGroup.Icon>
          <ToggleGroup.Icon value="strikethrough" label="Strikethrough">
            <TextStrikethrough className="size-icon-md" />
          </ToggleGroup.Icon>
        </ToggleGroup>
        <InspectorSection.Row columns={2}>
          <SegmentedControl fill className="w-full" value={formatting.alignment} onValueChange={actions.handleHorizontalAlighmentChange} aria-label="Horizontal text alignment">
            <SegmentedControl.Icon fill value="left" title="Align left" aria-label="Align left">
              <TextAlignLeft className="size-icon-md" />
            </SegmentedControl.Icon>
            <SegmentedControl.Icon fill value="center" title="Align center" aria-label="Align center">
              <TextAlignCenter className="size-icon-md" />
            </SegmentedControl.Icon>
            <SegmentedControl.Icon fill value="right" title="Align right" aria-label="Align right">
              <TextAlignRight className="size-icon-md" />
            </SegmentedControl.Icon>
            <SegmentedControl.Icon fill value="justify" title="Justify text" aria-label="Justify text">
              <TextAlignJustify className="size-icon-md" />
            </SegmentedControl.Icon>
          </SegmentedControl>
          <SegmentedControl fill className="w-full" value={formatting.verticalAlign} onValueChange={actions.handleVerticalAlighmentChange} aria-label="Vertical text alignment">
            <SegmentedControl.Icon fill value="top" title="Align top" aria-label="Align top">
              <AlignTopSimple className="size-icon-md" />
            </SegmentedControl.Icon>
            <SegmentedControl.Icon fill value="middle" title="Align middle" aria-label="Align middle">
              <AlignCenterVerticalSimple className="size-icon-md" />
            </SegmentedControl.Icon>
            <SegmentedControl.Icon fill value="bottom" title="Align bottom" aria-label="Align bottom">
              <AlignBottomSimple className="size-icon-md" />
            </SegmentedControl.Icon>
          </SegmentedControl>
        </InspectorSection.Row>
        <InspectorField label="Case">
          <Select value={formatting.caseTransform} onValueChange={actions.handleCaseChange} className="w-full">
            <Select.Option value="none">None</Select.Option>
            <Select.Option value="uppercase">Uppercase</Select.Option>
            <Select.Option value="sentence">Sentence</Select.Option>
          </Select>
        </InspectorField>
        <InspectorField label="Color">
          <ColorField value={textVisual.color} onValueChange={actions.handleTextColorChange} />
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

/** The letters' own Outline and Drop shadow. The text element's box has its own, with the shape sections. */
export function TextStyleSections() {
  const result = useTextInspector();
  if (!result) return null;

  const { state: { textPayload, textVisual }, actions: { updateTextVisual } } = result;
  const locked = Boolean(textPayload.locked);

  return (
    <>
      <OutlineSection title="Outline" value={textVisual} disabled={locked} onChange={updateTextVisual} />
      <ShadowSection title="Drop shadow" value={textVisual} disabled={locked} onChange={updateTextVisual} />
    </>
  );
}
