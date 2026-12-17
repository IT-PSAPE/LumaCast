import { useEffect, useId, useState, type ReactNode } from 'react';
import { Accordion, Banner, Checkbox, Field, Input, Label, Paragraph, Section, Select, Slider } from '@lumacast/ui';
import type { FileInfo, Settings } from '../shared/api';
import { formats, type Format, type Mode } from '../shared/formats';
import { choicesFor, type QueueItem } from './model';

import { timecode } from './SourcePreview';
export { SourcePreview } from './SourcePreview';

// The native numeric input inside the shared Field permits blank defaults and
// out-of-range drafts, which we validate as a group before exporting.
function NumericField({ label, value, placeholder, min, max, step = 1, disabled, errorId, onChange }: {
  label: string; value: number | undefined; placeholder?: string; min?: number; max?: number; step?: number;
  disabled: boolean; errorId?: string; onChange: (value: number | undefined) => void;
}) {
  return <Field invalid={!!errorId} disabled={disabled}>
    <Field.Label>{label}</Field.Label>
    <Input size="lg" type="number" min={min} max={max} step={step} value={value ?? ''} placeholder={placeholder} aria-describedby={errorId}
      onChange={(event) => onChange(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined)} />
  </Field>;
}

type ControlName = 'x' | 'y' | 'width' | 'height' | 'resizeWidth' | 'start' | 'end' | 'firstPage' | 'lastPage';
type SettingsIssue = { field: 'crop' | 'resize' | 'trim' | 'pages'; input: ControlName; message: string };

// Local preflight keeps errors next to the fields. Main repeats these checks
// before touching a source or creating output.
export function invalidSettings(item: QueueItem, mode: Mode, settings: Settings): SettingsIssue | undefined {
  const { file } = item;
  const { crop, resizeWidth, start, end, firstPage, lastPage } = settings;
  if (mode === 'edit' && file.category === 'image') {
    if (crop) {
      const width = file.width ?? 0;
      const height = file.height ?? 0;
      const bounds = { x: [0, width - 1], y: [0, height - 1], width: [1, width], height: [1, height] } as const;
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        const [min, max] = bounds[key];
        if (!Number.isInteger(crop[key]) || crop[key] < min || crop[key] > max) {
          return { field: 'crop', input: key, message: 'Keep the crop inside the image.' };
        }
      }
      if (crop.x + crop.width > width) return { field: 'crop', input: 'x', message: 'Keep the crop inside the image.' };
      if (crop.y + crop.height > height) return { field: 'crop', input: 'y', message: 'Keep the crop inside the image.' };
    }
    if (resizeWidth !== undefined) {
      if (!Number.isInteger(resizeWidth) || resizeWidth < 1 || resizeWidth > 16_384) return { field: 'resize', input: 'resizeWidth', message: 'Enter a width from 1 to 16,384 px.' };
      const width = crop?.width ?? file.width;
      const height = crop?.height ?? file.height;
      if (width && height) {
        const ratio = settings.rotation === 90 || settings.rotation === 270 ? width / height : height / width;
        if (resizeWidth * ratio > 16_384 || resizeWidth ** 2 * ratio > 100_000_000) return { field: 'resize', input: 'resizeWidth', message: 'Choose a smaller width for this image.' };
      }
    }
  }
  if (mode === 'edit' && (file.category === 'audio' || file.category === 'video')) {
    const first = start ?? 0;
    const last = end ?? file.duration;
    if (first < 0 || (last !== undefined && (last <= first || (file.duration !== undefined && last > file.duration + 0.01)))) {
      return { field: 'trim', input: first < 0 || (file.duration !== undefined && first >= file.duration) ? 'start' : 'end', message: 'Set an end time after the start and within the source duration.' };
    }
  }
  if (file.category === 'pdf' && (mode === 'edit' || settings.format === 'png')) {
    const first = firstPage ?? 1;
    const last = lastPage ?? file.pages ?? 0;
    if (!Number.isInteger(first) || first < 1 || first > (file.pages ?? 0)) return { field: 'pages', input: 'firstPage', message: 'Enter a valid page range.' };
    if (!Number.isInteger(last) || last < first || last > (file.pages ?? 0)) return { field: 'pages', input: 'lastPage', message: 'Enter a valid page range.' };
    if (settings.format === 'png' && last - first >= 100) return { field: 'pages', input: 'lastPage', message: 'Choose a range of up to 100 pages.' };
  }
  return undefined;
}

export function FormatSelect({ settings, choices, disabled, change, label = 'Output format', hideLabel = false }: {
  settings: Settings; choices: readonly Format[]; disabled: boolean; change: (format: Format) => void; label?: string; hideLabel?: boolean;
}) {
  return <Field disabled={disabled} labelPlacement={hideLabel ? 'hidden' : 'top'}>
    <Field.Label>{label}</Field.Label>
    <Select<Format> value={settings.format} onValueChange={change}>
      {choices.map((format) => <Select.Option<Format> key={format} value={format}>{formats[format]}</Select.Option>)}
    </Select>
  </Field>;
}

export function withFormat(settings: Settings, format: Format, mode: Mode): Settings {
  return { ...settings, format, quality: format === 'png' && mode !== 'compress' ? 100 : settings.quality };
}

export function hasQuality(file: FileInfo, format: Format) {
  return file.category !== 'pdf' && !['zip', 'gz', 'txt', 'json', 'csv', 'tsv', 'tiff', 'wav', 'aiff', 'flac'].includes(format);
}

export function conversionOptionsSummary(file: FileInfo, settings: Settings): string | undefined {
  if (file.category === 'pdf' && settings.format === 'png') {
    const first = settings.firstPage ?? 1;
    const last = settings.lastPage ?? file.pages ?? first;
    const total = last - first + 1;
    const outputs = `${total} ${total === 1 ? 'PNG' : 'PNGs'}`;
    if (first === 1 && last === file.pages) return outputs;
    return first === last ? `Page ${first} · ${outputs}` : `Pages ${first}–${last} · ${outputs}`;
  }
  if (hasQuality(file, settings.format)) return `Quality ${settings.quality}%`;
  return undefined;
}

export function hasConversionOptions(file: FileInfo, settings: Settings) {
  return conversionOptionsSummary(file, settings) !== undefined;
}

type EditorControls = { file: FileInfo; settings: Settings; disabled: boolean; change: (next: Settings) => void };

type ValidatedControls = EditorControls & { errorFor: (name: ControlName) => string | undefined };

function QualityField({ file, settings, disabled, change }: EditorControls) {
  if (!hasQuality(file, settings.format)) return null;
  return <Field disabled={disabled}>
    <Field.Label>Quality</Field.Label>
    <Slider min={1} max={100} step={1} value={settings.quality} valueText={`${settings.quality}%`} disabled={disabled}
      onValueChange={(quality) => change({ ...settings, quality })}><Slider.Value>{settings.quality}%</Slider.Value></Slider>
  </Field>;
}

function Detail({ name, title, summary, children }: { name: string; title: string; summary: string; children: ReactNode }) {
  return <Accordion.Item value={name}>
    <Accordion.Header>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <Label.sm tone="primary">{title}</Label.sm>
        <Label.xs tone="secondary" className="tabular-nums">{summary}</Label.xs>
      </span>
    </Accordion.Header>
    <Accordion.Panel className="flex flex-col gap-3">{children}</Accordion.Panel>
  </Accordion.Item>;
}

const rotations = [0, 90, 180, 270] as const;

function ImageDetails({ file, settings, change, disabled, errorFor }: ValidatedControls) {
  const { crop, rotation, resizeWidth } = settings;
  return <>
    {crop && <Detail name="crop" title="Crop coordinates" summary={`${crop.width} × ${crop.height} px`}>
      <Section.Row columns={2}>
        <NumericField label="Left (px)" min={0} value={crop.x} disabled={disabled} errorId={errorFor('x')} onChange={(value) => change({ ...settings, crop: { ...crop, x: value ?? 0 } })} />
        <NumericField label="Top (px)" min={0} value={crop.y} disabled={disabled} errorId={errorFor('y')} onChange={(value) => change({ ...settings, crop: { ...crop, y: value ?? 0 } })} />
      </Section.Row>
      <Section.Row columns={2}>
        <NumericField label="Width (px)" min={1} value={crop.width} disabled={disabled} errorId={errorFor('width')} onChange={(value) => change({ ...settings, crop: { ...crop, width: value ?? 0 } })} />
        <NumericField label="Height (px)" min={1} value={crop.height} disabled={disabled} errorId={errorFor('height')} onChange={(value) => change({ ...settings, crop: { ...crop, height: value ?? 0 } })} />
      </Section.Row>
    </Detail>}
    <Detail name="resize" title="Resize and rotate" summary={`${resizeWidth === undefined ? 'No resize' : resizeWidth + ' px wide'} · ${rotation ?? 0}°`}>
      <Section.Row columns={2}>
        <NumericField label="Resize width (px)" min={1} max={16384} value={resizeWidth}
          placeholder={String((rotation === 90 || rotation === 270 ? crop?.height ?? file.height : crop?.width ?? file.width) ?? 'Original')}
          disabled={disabled} errorId={errorFor('resizeWidth')} onChange={(next) => change({ ...settings, resizeWidth: next })} />
        <Field disabled={disabled}>
          <Field.Label>Rotate</Field.Label>
          <Select<(typeof rotations)[number]> value={rotation ?? 0} onValueChange={(next) => change({ ...settings, rotation: next || undefined })}>
            {rotations.map((angle) => <Select.Option key={angle} value={angle}>{`${angle}°`}</Select.Option>)}
          </Select>
        </Field>
      </Section.Row>
    </Detail>
  </>;
}

function TrimTimes({ file, settings, disabled, change, errorFor }: ValidatedControls) {
  return <Section.Row columns={2}>
    <NumericField label="Start time (s)" min={0} step={0.01} placeholder="0" value={settings.start} disabled={disabled} errorId={errorFor('start')}
      onChange={(start) => change({ ...settings, start })} />
    <NumericField label="End time (s)" min={0} step={0.01} placeholder={file.duration?.toFixed(2) ?? 'End of file'} value={settings.end} disabled={disabled}
      errorId={errorFor('end')} onChange={(end) => change({ ...settings, end })} />
  </Section.Row>;
}

function PageRange({ file, settings, disabled, change, errorFor }: ValidatedControls) {
  const pages = file.pages ?? 1;
  const count = (settings.lastPage ?? pages) - (settings.firstPage ?? 1) + 1;
  return <Section>
    <Section.Header>Pages to export</Section.Header>
    <Section.Row columns={2}>
      <NumericField label="First page" min={1} max={pages} placeholder="1" value={settings.firstPage} disabled={disabled} errorId={errorFor('firstPage')}
        onChange={(firstPage) => change({ ...settings, firstPage })} />
      <NumericField label="Last page" min={1} max={pages} placeholder={String(pages)} value={settings.lastPage} disabled={disabled} errorId={errorFor('lastPage')}
        onChange={(lastPage) => change({ ...settings, lastPage })} />
    </Section.Row>
    {!errorFor('firstPage') && !errorFor('lastPage') && <Paragraph.xs tone="secondary">{count} of {pages} {pages === 1 ? 'page' : 'pages'}{settings.format === 'png' ? ' · One PNG per page' : ''}</Paragraph.xs>}
  </Section>;
}

function CompressionSettings(props: EditorControls) {
  const { file, settings, change, disabled } = props;
  const [formatOpen, setFormatOpen] = useState<boolean>();
  if (file.category === 'pdf') {
    const preset = settings.quality < 45 ? 35 : settings.quality < 80 ? 60 : 90;
    return <Field disabled={disabled}>
      <Field.Label>Compression preset</Field.Label>
      <Select<number> value={preset} onValueChange={(quality) => change({ ...settings, quality })}>
        <Select.Option value={35}>Small</Select.Option>
        <Select.Option value={60}>Balanced</Select.Option>
        <Select.Option value={90}>High quality</Select.Option>
      </Select>
      <Field.Hint>PDF compression may flatten interactive content.</Field.Hint>
    </Field>;
  }
  const adjustableQuality = hasQuality(file, settings.format);
  const showFormat = formatOpen ?? !adjustableQuality;
  return <>
    {adjustableQuality && <QualityField {...props} />}
    <Accordion size="sm" variant="bordered" value={showFormat ? ['format'] : []}
      onValueChange={(values) => setFormatOpen(values.includes('format'))}>
      <Detail name="format" title="Output format" summary={formats[settings.format]}>
        <FormatSelect settings={settings} choices={choicesFor(file, 'compress')} disabled={disabled}
          change={(format) => {
            setFormatOpen(true);
            change(withFormat(settings, format, 'compress'));
          }} />
      </Detail>
    </Accordion>
  </>;
}

function EditSettings({ issue, ...props }: ValidatedControls & { issue?: SettingsIssue }) {
  const { file, settings, disabled, change } = props;
  const [opened, setOpened] = useState<string[]>([]);
  const forced = issue?.field;
  // Mount invalid inputs on this render so Review settings can focus the new file immediately.
  const value = forced && !opened.includes(forced) ? [...opened, forced] : opened;
  useEffect(() => {
    if (forced) setOpened((previous) => previous.includes(forced) ? previous : [...previous, forced]);
  }, [forced]);
  const isMedia = file.category === 'video' || file.category === 'audio';
  const hasDuration = file.duration !== undefined && file.duration > 0;
  const trim = <TrimTimes {...props} />;
  const choices = choicesFor(file, 'edit');
  const quality = hasQuality(file, settings.format);
  return <>
    {file.category === 'image' && <Checkbox label="Crop image" checked={!!settings.crop} disabled={disabled}
      onCheckedChange={(checked) => change({ ...settings, crop: checked ? { x: 0, y: 0, width: file.width ?? 1, height: file.height ?? 1 } : undefined })} />}
    {file.category === 'pdf' && <PageRange {...props} />}
    {isMedia && !hasDuration && trim}
    <Accordion size="sm" variant="bordered" value={value} onValueChange={setOpened}>
      {file.category === 'image' && <ImageDetails {...props} />}
      {isMedia && hasDuration && <Detail name="trim" title="Exact trim times" summary={`${timecode(settings.start ?? 0)} – ${timecode(settings.end ?? file.duration ?? 0)}`}>
        {trim}
      </Detail>}
      {(choices.length > 1 || quality) && <Detail name="output" title="Export format" summary={quality ? `${formats[settings.format]} · ${settings.quality}%` : formats[settings.format]}>
        <FormatSelect settings={settings} choices={choices} disabled={disabled} change={(format) => change(withFormat(settings, format, 'edit'))} />
        <QualityField {...props} />
      </Detail>}
    </Accordion>
    {file.category === 'pdf' && <Paragraph.xs tone="secondary">Saving selected pages as a PDF may flatten interactive content.</Paragraph.xs>}
  </>;
}

export function OutputSettings({ mode, item, settings, unavailable, busy, change }: {
  mode: Mode; item?: QueueItem; settings?: Settings; unavailable?: string; busy: boolean;
  change: (settings: Settings) => void;
}) {
  const errorId = useId();
  if (unavailable) return <Banner tone="warning" size="sm" live="off">{unavailable}</Banner>;
  if (!settings) return null;
  if (mode === 'archive') return <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
    <div className="w-40"><FormatSelect settings={settings} choices={['zip', 'gz']} disabled={busy}
      change={(format) => change(withFormat(settings, format, mode))} /></div>
    <Paragraph.xs tone="secondary">{settings.format === 'gz' ? 'One GZIP per included file.' : 'One ZIP containing the included files.'}</Paragraph.xs>
  </div>;
  if (!item) return null;
  const { file } = item;
  const issue = invalidSettings(item, mode, settings);
  const controls = { file, settings, disabled: busy, change,
    errorFor: (name: ControlName) => name === issue?.input ? errorId : undefined };
  return <div className="flex min-w-0 flex-col gap-3">
    {mode === 'compress' && <CompressionSettings key={file.id} {...controls} />}
    {mode === 'edit' && <EditSettings key={file.id} {...controls} issue={issue} />}
    {mode === 'convert' && (file.category === 'pdf' && settings.format === 'png'
      ? <PageRange {...controls} /> : <QualityField {...controls} />)}
    {issue && <Paragraph.xs id={errorId} tone="error" role="alert">{issue.message}</Paragraph.xs>}
    {mode !== 'convert' && file.note && <Paragraph.xs tone="secondary">{file.note}</Paragraph.xs>}
  </div>;
}
