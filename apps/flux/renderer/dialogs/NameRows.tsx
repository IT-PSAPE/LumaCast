import { exportNames, type ExportNaming, type ExportOptions, type Photo } from '@lumacast/photo-model';
import { Label, NumberField, Select, TextField } from '@lumacast/ui';
import { withNumbers } from './export-options';
import { FormRow } from './FormRow';

/** How the files will be called, with the first name below it. */
export function NameRows({
  naming,
  photos,
  format,
  onChange,
}: {
  naming: ExportNaming;
  photos: readonly Photo[];
  format: ExportOptions['format'];
  onChange: (naming: ExportNaming) => void;
}) {
  const change = (next: Partial<ExportNaming>) => onChange({ ...naming, ...next });
  const [example] = exportNames(photos, naming, format);
  // The field comes in beside the choice, so the rows below keep their place.
  return (
    <>
      <FormRow label="Name">
        <Select
          aria-label="Name"
          className="min-w-0 flex-1"
          value={naming.base}
          onValueChange={(base: ExportNaming['base']) => onChange(withNumbers({ ...naming, base }, photos.length))}
        >
          <Select.Option value="original">Original name</Select.Option>
          <Select.Option value="custom">Custom name</Select.Option>
        </Select>
        {naming.base === 'custom' ? (
          <TextField
            aria-label="Custom name"
            className="min-w-0 flex-1"
            maxLength={80}
            value={naming.custom}
            onValueChange={(custom) => change({ custom })}
          />
        ) : null}
      </FormRow>
      <FormRow label="Prefix">
        <TextField
          aria-label="Prefix"
          className="w-full"
          maxLength={40}
          value={naming.prefix}
          onValueChange={(prefix) => change({ prefix })}
        />
      </FormRow>
      <FormRow label="Suffix">
        <Select
          aria-label="Suffix"
          className="min-w-0 flex-1"
          value={naming.suffix}
          onValueChange={(suffix: ExportNaming['suffix']) => change({ suffix })}
        >
          <Select.Option value="none">None</Select.Option>
          <Select.Option value="number">Number</Select.Option>
          <Select.Option value="date">Date taken</Select.Option>
          <Select.Option value="text">Text</Select.Option>
        </Select>
        {naming.suffix === 'number' ? (
          <NumberField
            aria-label="Start at"
            className="min-w-0 flex-1"
            min={0}
            max={999_999}
            commitOn="change"
            value={naming.start}
            onValueChange={(start) => change({ start })}
          >
            <span aria-hidden="true" className="order-first shrink-0 text-label-sm text-tertiary">
              Start at
            </span>
          </NumberField>
        ) : null}
        {naming.suffix === 'text' ? (
          <TextField
            aria-label="Suffix text"
            className="min-w-0 flex-1"
            maxLength={80}
            value={naming.text}
            onValueChange={(text) => change({ text })}
          />
        ) : null}
      </FormRow>
      <FormRow label="Example">
        <Label.md role="status" title={example} className="min-w-0 truncate tabular-nums">
          {example ?? ''}
        </Label.md>
      </FormRow>
    </>
  );
}
