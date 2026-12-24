import { audioFormats, formatNames, imageFormats, videoFormats, type MediaFormat } from '@lumacast/media-model';
import { Button, Checkbox, Slider, Tooltip } from '@lumacast/ui';
import { DeviceRotate, FlipHorizontal, SlidersHorizontal, SpeakerHigh } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import type { Choices, FileInfo, PictureChoices, SoundChoices, Tools, VideoChoices } from '../shared/api';
import { Bar, BarNote, Divider, Space } from './Bar';
import { canMake } from './choices';
import { shapeName, shapes, type ShapeId } from './framing';
import { exportLabel } from './messages';
import { Picker } from './Picker';
import { SizeField } from './SizeField';
import { hasQuality, isSoundOnly } from './store';
import type { Sizes } from './use-sizes';
import { useWideBar } from './use-media';

export function gainText(gain: number): string { return `${gain > 0 ? '+' : ''}${gain} dB`; }

export interface ConvertBarProps {
  file: FileInfo;
  choices: VideoChoices | PictureChoices | SoundChoices;
  tools: Tools;
  shape: ShapeId;
  gain: number;
  /** The file on screen has a problem, so there is nothing to crop or turn. The others can still be exported. */
  unusable: boolean;
  /** Files that can be exported, and how many of them Export covers. */
  count: number;
  exporting: number;
  sizes: Sizes;
  /** Nothing here can be changed. */
  disabled: boolean;
  canExport: boolean;
  /** Why Export is off, when nothing on screen says so. */
  reason: string | null;
  optionsOpen: boolean;
  onShape: (shape: ShapeId) => void;
  onTurn: () => void;
  onMirror: () => void;
  onCropAll: () => void;
  onGain: (gain: number) => void;
  onChoose: (change: Partial<Choices>) => void;
  onOptions: () => void;
  onExport: () => void;
}

export function ConvertBar(props: ConvertBarProps) {
  const { choices, exporting, sizes, disabled, unusable, canExport, reason, optionsOpen, onChoose, onOptions, onExport } = props;
  const wide = useWideBar();
  const quality = !disabled && hasQuality(choices);
  const slider = <Slider aria-label="Quality" min={1} max={100} value={sizes.quality} disabled={!quality} className={wide ? 'w-32.5 shrink-0' : 'w-24 shrink-0'}
    valueText={`${sizes.quality} of 100`} onValueChange={(value) => onChoose({ quality: value })} />;

  return <Bar label="Convert">
    {choices.kind === 'sound' ? <SoundTools {...props} wide={wide} /> : <PictureTools {...props} wide={wide} />}
    <Divider />
    <FormatPicker {...props} />
    {wide ? <Ends disabled={!quality}>{slider}</Ends> : slider}
    <SizeField bytes={disabled ? null : sizes.total} measuring={sizes.measuring} several={exporting > 1} smallest={quality ? sizes.smallest : null} disabled={!quality}
      className={wide ? 'w-27' : 'w-21'} onChange={(totalBytes) => onChoose({ totalBytes })} />
    <Space />
    {wide ? <Button pressed={optionsOpen} disabled={disabled || unusable} aria-expanded={optionsOpen} onClick={onOptions}>
      <SlidersHorizontal aria-hidden="true" className="size-button-glyph" />More Options
    </Button> : <Tooltip content="More Options"><Button.Icon label="More Options" pressed={optionsOpen} disabled={disabled || unusable} aria-expanded={optionsOpen} onClick={onOptions}>
      <SlidersHorizontal aria-hidden="true" />
    </Button.Icon></Tooltip>}
    <Button variant="primary" disabled={disabled || !canExport} onClick={onExport}>{exportLabel(choices.kind, exporting, !wide)}</Button>
    {reason ? <BarNote>{reason}</BarNote> : null}
  </Bar>;
}

function Ends({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  const word = `shrink-0 text-body-md text-tertiary ${disabled ? 'opacity-50' : ''}`;
  return <><span aria-hidden="true" className={word}>Smaller</span>{children}<span aria-hidden="true" className={word}>Better</span></>;
}

function PictureTools({ choices, shape, count, disabled, unusable, wide, onShape, onTurn, onMirror, onCropAll }: ConvertBarProps & { wide: boolean }) {
  const off = disabled || unusable || isSoundOnly(choices);
  return <>
    <Picker label="Shape" value={shapeName(shape)} disabled={off} className="w-24" menuClassName="w-37.5">
      {shapes.map(({ id, name }) => <Picker.Item key={id} id={id} label={name} checked={id === shape} onSelect={() => onShape(id)} />)}
      {wide ? null : <><Picker.Separator /><Picker.Item label={count > 1 ? `Crop All ${count}` : 'Crop All'} disabled={count < 2} onSelect={onCropAll} /></>}
    </Picker>
    <Tooltip content="Rotate"><Button.Icon label="Rotate" disabled={off} onClick={onTurn}><DeviceRotate aria-hidden="true" /></Button.Icon></Tooltip>
    <Tooltip content="Mirror"><Button.Icon label="Mirror" disabled={off} onClick={onMirror}><FlipHorizontal aria-hidden="true" /></Button.Icon></Tooltip>
    {wide ? <Button className="w-24 shrink-0" disabled={off || count < 2} onClick={onCropAll}>Crop All</Button> : null}
  </>;
}

function SoundTools({ choices, gain, disabled, unusable, wide, onGain, onChoose }: ConvertBarProps & { wide: boolean }) {
  if (choices.kind !== 'sound') return null;
  return <>
    <SpeakerHigh aria-hidden="true" className={`size-icon-md shrink-0 text-tertiary ${disabled ? 'opacity-50' : ''}`} />
    <Slider aria-label="Volume" min={-24} max={24} value={gain} valueText={gainText(gain)} disabled={disabled || unusable}
      className={wide ? 'w-22.5 shrink-0' : 'w-14 shrink-0'} onValueChange={onGain} />
    <span aria-hidden="true" className={`w-10.5 shrink-0 text-label-md tabular-nums ${disabled ? 'opacity-50' : ''}`}>{gainText(gain)}</span>
    <Checkbox className="shrink-0" label={wide ? 'Even out loudness' : 'Even out'} checked={choices.evenLoudness} disabled={disabled}
      onCheckedChange={(evenLoudness) => onChoose({ evenLoudness })} />
  </>;
}

function FormatPicker({ file, choices, tools, disabled, onChoose }: ConvertBarProps) {
  const item = (format: MediaFormat, off = false) => <Picker.Item key={format} id={format} label={formatNames[format]} checked={format === choices.format}
    disabled={off || (choices.kind !== 'picture' && !canMake(tools, format))} onSelect={() => onChoose({ format } as Partial<Choices>)} />;
  const silent = choices.kind === 'video' && file.hasAudio === false;
  return <Picker label="Format" value={formatNames[choices.format]} disabled={disabled} className="w-21">
    {choices.kind === 'picture' ? imageFormats.map((format) => item(format))
      : choices.kind === 'sound' ? audioFormats.map((format) => item(format))
        : <>
          <Picker.Heading>Video</Picker.Heading>
          {videoFormats.map((format) => item(format))}
          <Picker.Separator />
          <Picker.Heading>{silent ? 'This video has no sound' : 'Sound only'}</Picker.Heading>
          {audioFormats.map((format) => item(format, silent))}
        </>}
  </Picker>;
}
