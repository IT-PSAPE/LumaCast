import type { Ref } from 'react';
import type { RichBoxStyle, RangeStyle } from '@lumacast/composition';
import { Bold, Italic, List, ListOrdered, Strikethrough, Underline } from 'lucide-react';
import { ColorField, SegmentedControl } from '@lumacast/ui';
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
      <SegmentedControl label="Text formatting" selectionMode="multiple" value={activeFormatting} onValueChange={handleFormattingToggle}>
        <SegmentedControl.Icon value="bold" title="Bold"><Bold className="size-4" /></SegmentedControl.Icon>
        <SegmentedControl.Icon value="italic" title="Italic"><Italic className="size-4" /></SegmentedControl.Icon>
        <SegmentedControl.Icon value="underline" title="Underline"><Underline className="size-4" /></SegmentedControl.Icon>
        <SegmentedControl.Icon value="strikethrough" title="Strikethrough"><Strikethrough className="size-4" /></SegmentedControl.Icon>
      </SegmentedControl>
      <SegmentedControl
        label="List type"
        value={rangeStyle?.listType.value ?? ''}
        onValueChange={(value) => {
          const next = Array.isArray(value) ? value[0] ?? '' : value;
          onListChange(next === 'bullet' ? 'bullet' : next === 'number' ? 'number' : null);
        }}
      >
        <SegmentedControl.Icon value="bullet" title="Bullet list"><List className="size-4" /></SegmentedControl.Icon>
        <SegmentedControl.Icon value="number" title="Numbered list"><ListOrdered className="size-4" /></SegmentedControl.Icon>
      </SegmentedControl>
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
        <ColorField
          allowAlpha={false}
          label="Text color"
          labelPlacement="hidden"
          value={rangeStyle?.color.mixed ? (box.color ?? '#ffffff') : rangeStyle?.color.value ?? box.color ?? '#ffffff'}
          onValueChange={(color) => onToggle({ color })}
        />
      </div>
    </div>
  );
}
