import { List, ListNumbers, TextB, TextItalic, TextStrikethrough, TextUnderline } from '@phosphor-icons/react';
import type { Ref } from 'react';
import type { RichBoxStyle, RangeStyle } from '@lumacast/composition';
import { ColorField, ToggleGroup, Field } from '@lumacast/ui';
import { FieldInput } from '@renderer/components/form/field';
import type { InlineFontSizeField } from './inline-text-font-size';

interface InlineTextToolbarProps {
  toolbarRef: Ref<HTMLDivElement>;
  left: number;
  top: number;
  rangeStyle: RangeStyle | null;
  box: RichBoxStyle;
  fontSize: InlineFontSizeField;
  onToggle: (patch: { weight?: number; italic?: boolean; underline?: boolean; strikethrough?: boolean; color?: string }) => void;
  onListChange: (kind: 'bullet' | 'number' | null) => void;
}

export function InlineTextToolbar({ toolbarRef, left, top, rangeStyle, box, fontSize, onToggle, onListChange }: InlineTextToolbarProps) {
  const activeFormatting: string[] = [];
  if (rangeStyle?.bold.value && !rangeStyle.bold.mixed) activeFormatting.push('bold');
  if (rangeStyle?.italic.value && !rangeStyle.italic.mixed) activeFormatting.push('italic');
  if (rangeStyle?.underline.value && !rangeStyle.underline.mixed) activeFormatting.push('underline');
  if (rangeStyle?.strikethrough.value && !rangeStyle.strikethrough.mixed) activeFormatting.push('strikethrough');

  const handleFormattingToggle = (value: string | string[]) => {
    const next = Array.isArray(value) ? value : [value];
    if (next.includes('bold') !== activeFormatting.includes('bold')) onToggle({ weight: rangeStyle?.bold.value ? 400 : 700 });
    else if (next.includes('italic') !== activeFormatting.includes('italic')) onToggle({ italic: !rangeStyle?.italic.value });
    else if (next.includes('underline') !== activeFormatting.includes('underline')) onToggle({ underline: !rangeStyle?.underline.value });
    else if (next.includes('strikethrough') !== activeFormatting.includes('strikethrough')) onToggle({ strikethrough: !rangeStyle?.strikethrough.value });
  };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Text formatting toolbar"
      className="absolute z-20 flex items-center gap-1.5 rounded-surface border border-primary bg-primary px-1.5 py-1 shadow-lg"
      style={{ left, top }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <ToggleGroup aria-label="Text formatting" value={activeFormatting} onValueChange={handleFormattingToggle}>
        <ToggleGroup.Icon value="bold" label="Bold"><TextB className="size-icon-sm" /></ToggleGroup.Icon>
        <ToggleGroup.Icon value="italic" label="Italic"><TextItalic className="size-icon-sm" /></ToggleGroup.Icon>
        <ToggleGroup.Icon value="underline" label="Underline"><TextUnderline className="size-icon-sm" /></ToggleGroup.Icon>
        <ToggleGroup.Icon value="strikethrough" label="Strikethrough"><TextStrikethrough className="size-icon-sm" /></ToggleGroup.Icon>
      </ToggleGroup>
      <ToggleGroup
        aria-label="List type"
        multiple={false}
        value={rangeStyle?.listType.value ? [rangeStyle.listType.value] : []}
        onValueChange={(values) => {
          const next = values[0] ?? '';
          onListChange(next === 'bullet' ? 'bullet' : next === 'number' ? 'number' : null);
        }}
      >
        <ToggleGroup.Icon value="bullet" label="Bullet list"><List className="size-icon-sm" /></ToggleGroup.Icon>
        <ToggleGroup.Icon value="number" label="Numbered list"><ListNumbers className="size-icon-sm" /></ToggleGroup.Icon>
      </ToggleGroup>
      {/* The wrapper stops the toolbar's `onMouseDown preventDefault` (which
          protects the editor selection for the buttons) from firing on the
          field itself, so the input can still receive focus. */}
      <div role="presentation" onMouseDown={(event) => event.stopPropagation()}>
        <FieldInput
          type="number"
          min={1}
          ariaLabel="Font size"
          placeholder="Size"
          value={fontSize.value}
          className="w-14"
          onChange={fontSize.onChange}
          onKeyDown={fontSize.onKeyDown}
          onBlur={fontSize.onBlur}
        />
      </div>
      <div className="w-28">
        <Field labelPlacement="hidden">
          <Field.Label>Text color</Field.Label>
          <ColorField
            allowAlpha={false}
            value={rangeStyle?.color.mixed ? (box.color ?? '#ffffff') : rangeStyle?.color.value ?? box.color ?? '#ffffff'}
            onValueChange={(color) => onToggle({ color })}
          />
        </Field>
      </div>
    </div>
  );
}
