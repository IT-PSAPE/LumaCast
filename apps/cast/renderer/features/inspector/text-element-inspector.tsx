import { AlignBottomSimple, AlignCenterVerticalSimple, AlignTopSimple, Ruler, Sun } from '@phosphor-icons/react';
import { useId } from 'react';
import type { StrokePosition } from '@lumacast/composition';
import { cn, Checkbox, ColorField, SegmentedControl, ToggleGroup, EmptyState, Label, Select, TextField, Field, ArrowsHorizontal, ArrowsOut, ArrowsVertical, TextAa, TextAlignCenter, TextAlignJustify, TextAlignLeft, TextAlignRight, TextB, TextItalic, TextStrikethrough, TextT, TextUnderline } from '@lumacast/ui';
import { FieldIcon, FieldInput } from '../../components/form/field';
import { useTextInspector } from './use-text-inspector';

import { Section } from '../../components/layout/inspector-section';
import { parseNumber } from '@renderer/utils/slides';

export function TextElementInspector() {
  const autoFitLabelId = useId();
  const strokeLabelId = useId();
  const shadowLabelId = useId();
  const result = useTextInspector();

  if (!result) {
    return <EmptyState.Root fill><EmptyState.Title>Select an object to edit text properties.</EmptyState.Title></EmptyState.Root>;
  }

  const { state, actions } = result;
  const { textPayload, formatting, textVisual, activeFormattingStyles, fontOptions } = state;
  const {
    handleTextChange, handleFontFamilyChange, handleWeightChange,
    handleFontSizeChange, handleAutoFitToggle, handleMaxFontSizeChange,
    handleLineHeightChange, handleLetterSpacingChange, handleTextColorChange,
    handleCaseChange, handleTextStyleToggle, handleVerticalAlighmentChange,
    handleHorizontalAlighmentChange, updateTextVisual,
  } = actions;

  return (
    <fieldset className={cn('m-0 min-w-0 border-0 p-0', textPayload.locked && 'opacity-50')} disabled={textPayload.locked}>
      <Section.Root>
        <Section.Header>
          <Label.sm>Content</Label.sm>
        </Section.Header>
        <Section.Body>
          <Field labelPlacement="hidden">
            <Field.Label>Text content</Field.Label>
            <TextField value={textPayload.text} onValueChange={handleTextChange} className="w-full" />
          </Field>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm>Typography</Label.sm>
          <div className="ml-auto flex items-center gap-1.5">
            <Label.sm id={autoFitLabelId}>Auto-fit</Label.sm>
            <Checkbox aria-labelledby={autoFitLabelId} checked={formatting.autoFit} onCheckedChange={handleAutoFitToggle} />
          </div>
        </Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Font family</Field.Label>
              <Select
                value={formatting.fontFamily}
                onValueChange={handleFontFamilyChange}
                className="w-full"
              >
                {fontOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Font weight</Field.Label>
              <TextField value={formatting.weight} onValueChange={handleWeightChange} className="w-full" />
            </Field>
          </Section.Row>
          <Section.Row columns={2}>
            {formatting.autoFit ? (
              <FieldInput type="number" value={formatting.autoFitMaxFontSize} onChange={handleMaxFontSizeChange}>
                <FieldIcon><ArrowsOut className="size-icon-md" /></FieldIcon>
              </FieldInput>
            ) : (
              <FieldInput type="number" value={formatting.fontSize} onChange={handleFontSizeChange}>
                <FieldIcon><TextT className="size-icon-md" /></FieldIcon>
              </FieldInput>
            )}
            <FieldInput type="number" value={formatting.lineHeight} onChange={handleLineHeightChange}>
              <FieldIcon><TextAa className="size-icon-md" /></FieldIcon>
            </FieldInput>
          </Section.Row>
          <Section.Row columns={2}>
            <FieldInput type="number" value={formatting.letterSpacing} onChange={handleLetterSpacingChange} step={0.5} ariaLabel="Letter spacing">
              <FieldIcon><ArrowsHorizontal className="size-icon-md" /></FieldIcon>
            </FieldInput>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm>Formatting</Label.sm>
        </Section.Header>
        <Section.Body>
          <ToggleGroup fill aria-label="Text formatting" value={activeFormattingStyles} onValueChange={handleTextStyleToggle}>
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
          <Section.Row columns={2}>
            <Field labelPlacement="hidden">
              <Field.Label>Text case</Field.Label>
              <Select
                value={formatting.caseTransform}
                onValueChange={handleCaseChange}
                className="w-full"
              >
                <Select.Option value="none">None</Select.Option>
                <Select.Option value="uppercase">Uppercase</Select.Option>
                <Select.Option value="sentence">Sentence</Select.Option>
              </Select>
            </Field>
            <Field labelPlacement="hidden">
              <Field.Label>Text color</Field.Label>
              <ColorField value={textVisual.color} onValueChange={handleTextColorChange} />
            </Field>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm>Alignment</Label.sm>
        </Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <SegmentedControl fill className="w-full" value={formatting.alignment} onValueChange={handleHorizontalAlighmentChange} aria-label="Horizontal text alignment">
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

            <SegmentedControl fill className="w-full" value={formatting.verticalAlign} onValueChange={handleVerticalAlighmentChange} aria-label="Vertical text alignment">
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
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm id={strokeLabelId}>Text Stroke</Label.sm>
          <Checkbox className='ml-auto' aria-labelledby={strokeLabelId} checked={textVisual.strokeEnabled} onCheckedChange={(enabled) => updateTextVisual({ strokeEnabled: enabled })} />
        </Section.Header>
        {textVisual.strokeEnabled ? (
          <Section.Body>
            <Section.Row>
              <Field labelPlacement="hidden" className="flex-1">
                <Field.Label>Stroke color</Field.Label>
                <ColorField
                  value={textVisual.strokeColor}
                  onValueChange={(value: string) => { updateTextVisual({ strokeColor: value }); }}
                />
              </Field>
            </Section.Row>
            <Section.Row columns={2}>
              <Field labelPlacement="hidden">
                <Field.Label>Stroke position</Field.Label>
                <Select
                  value={textVisual.strokePosition}
                  onValueChange={(value: string) => { updateTextVisual({ strokePosition: value as StrokePosition }); }}
                  className="w-full"
                >
                  <Select.Option value="inside">Inside</Select.Option>
                  <Select.Option value="center">Center</Select.Option>
                  <Select.Option value="outside">Outside</Select.Option>
                </Select>
              </Field>
              <FieldInput type="number" value={textVisual.strokeWidth} onChange={(value: string) => { updateTextVisual({ strokeWidth: Math.max(0, parseNumber(value, textVisual.strokeWidth)) }); }}>
                <FieldIcon><Ruler className="size-icon-md" /></FieldIcon>
              </FieldInput>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>

      <Section.Root>
        <Section.Header>
          <Label.sm id={shadowLabelId}>Text Shadow</Label.sm>
          <Checkbox className='ml-auto' aria-labelledby={shadowLabelId} checked={textVisual.shadowEnabled} onCheckedChange={(enabled) => updateTextVisual({ shadowEnabled: enabled })} />
        </Section.Header>
        {textVisual.shadowEnabled ? (
          <Section.Body>
            <Section.Row columns={2}>
              <FieldInput type="number" value={textVisual.shadowOffsetX} onChange={(value: string) => { updateTextVisual({ shadowOffsetX: parseNumber(value, textVisual.shadowOffsetX) }); }}>
                <FieldIcon><ArrowsHorizontal className="size-icon-md" /></FieldIcon>
              </FieldInput>
              <FieldInput type="number" value={textVisual.shadowOffsetY} onChange={(value: string) => { updateTextVisual({ shadowOffsetY: parseNumber(value, textVisual.shadowOffsetY) }); }}>
                <FieldIcon><ArrowsVertical className="size-icon-md" /></FieldIcon>
              </FieldInput>
            </Section.Row>
            <Section.Row columns={2}>
              <FieldInput type="number" value={textVisual.shadowBlur} onChange={(value: string) => { updateTextVisual({ shadowBlur: Math.max(0, parseNumber(value, textVisual.shadowBlur)) }); }}>
                <FieldIcon><Sun className="size-icon-md" /></FieldIcon>
              </FieldInput>
            </Section.Row>
            <Section.Row>
              <Field labelPlacement="hidden" className="flex-1">
                <Field.Label>Shadow color</Field.Label>
                <ColorField
                  value={textVisual.shadowColor}
                  onValueChange={(value: string) => { updateTextVisual({ shadowColor: value }); }}
                />
              </Field>
            </Section.Row>
          </Section.Body>
        ) : null}
      </Section.Root>
    </fieldset>
  );
}
