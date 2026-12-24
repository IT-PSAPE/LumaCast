import {
  audioRates, isLossless, isVideoFormat, type EncodeSpeed, type VideoCodec,
} from '@lumacast/media-model';
import { Checkbox, cn, Input, Select, Slider } from '@lumacast/ui';
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Choices, FileEdit, FileInfo, PictureChoices, SoundChoices, Tools, VideoChoices } from '../shared/api';
import { canEncode, codecNames, codecsFor } from './choices';
import { gainText } from './ConvertBar';
import { framedSize } from './framing';
import { longestSideWords } from './messages';
import { soundRate } from './sizes';
import { isSoundOnly } from './store';
import { useWideWindow } from './use-media';

interface OptionsProps<C> {
  file: FileInfo;
  edit: FileEdit;
  choices: C;
  tools: Tools;
  count: number;
  /** kbps the picture of a video comes out at now. */
  videoRate: number | null;
  sideLimit: number;
  onEdit: (change: Partial<FileEdit>) => void;
  onChoose: (change: Partial<Choices>) => void;
}

/** The panel over the bar. What belongs to one file says "this"; the rest is for all of them. */
export function MoreOptions(props: OptionsProps<VideoChoices | PictureChoices | SoundChoices>) {
  const wide = useWideWindow();
  const { choices } = props;
  const columns = !wide ? 'grid-cols-2 gap-x-8 px-4' : choices.kind === 'sound' ? 'grid-cols-3 gap-x-8 px-6' : 'grid-cols-4 gap-x-8 px-6 max-[1099px]:gap-x-5';
  return <section aria-label="More Options"
    className={cn('grid shrink-0 content-start gap-y-5 overflow-y-auto border-t border-secondary pt-5 pb-5', choices.kind === 'video' ? 'max-h-[calc(100vh-30.25rem)]' : 'max-h-[calc(100vh-26.25rem)]', columns)}>
    {choices.kind === 'video' ? <VideoOptions {...props} choices={choices} />
      : choices.kind === 'picture' ? <PictureOptions {...props} choices={choices} /> : <SoundOptions {...props} choices={choices} />}
  </section>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
    <h2 id={id} className="text-label-md">{title}</h2>
    {children}
  </div>;
}

function Row({ label, off, children }: { label: string; off?: boolean; children: ReactNode }) {
  return <div className="flex h-7 min-w-0 items-center">
    <span aria-hidden="true" className={cn('w-27.5 shrink-0 truncate min-[900px]:max-[1099px]:w-22 text-body-md text-tertiary', off && 'opacity-50')}>{label}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>;
}

function Tick({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return <div className="flex h-7 items-center"><Checkbox label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} /></div>;
}

type Option<T> = readonly [value: T, name: string, off?: boolean];

function Pick<T>({ label, value, options, disabled, onChange }: { label: string; value: T; options: readonly Option<T>[]; disabled?: boolean; onChange: (value: T) => void }) {
  return <Row label={label} off={disabled}>
    <Select<T> aria-label={label} className="min-[900px]:max-[1099px]:px-2 min-[900px]:max-[1099px]:gap-1" value={value} disabled={disabled} onValueChange={onChange}>
      {options.map(([option, name, off]) => <Select.Option key={String(option)} value={option} disabled={off}>{name}</Select.Option>)}
    </Select>
  </Row>;
}

function Words({ label, value, placeholder, disabled, invalid, describedBy, onCommit }: {
  label: string; value: string; placeholder?: string; disabled?: boolean; invalid?: boolean; describedBy?: string; onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  }
  function keyDown(event: KeyboardEvent) {
    if (event.key === 'Enter') commit();
    if (event.key === 'Escape') setDraft(null);
  }
  return <Row label={label} off={disabled}>
    <Input aria-label={label} className="w-full px-2" value={draft ?? value} placeholder={placeholder} disabled={disabled} invalid={invalid} aria-describedby={describedBy}
      spellCheck={false} maxLength={500} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={keyDown} />
  </Row>;
}

function Scale({ label, value, from, to, text, disabled, onChange }: { label: string; value: number; from: number; to: number; text: string; disabled?: boolean; onChange: (value: number) => void }) {
  return <Row label={label} off={disabled}>
    <Slider aria-label={label} min={from} max={to} value={value} valueText={text} disabled={disabled} onValueChange={onChange}><Slider.Value>{text}</Slider.Value></Slider>
  </Row>;
}

const speeds: Option<number>[] = [[0.5, 'Half'], [0.75, '0.75×'], [1, 'Normal'], [1.25, '1.25×'], [1.5, '1.5×'], [2, 'Double']];
const fades: Option<number>[] = [[0, 'None'], [0.5, 'Half a second'], [1, '1 second'], [2, '2 seconds'], [3, '3 seconds'], [5, '5 seconds'], [10, '10 seconds']];
const channelChoices: Option<1 | 2 | undefined>[] = [[undefined, 'Same as file'], [2, 'Stereo'], [1, 'Mono']];
const heights = [2160, 1440, 1080, 720, 480, 360];
const frameRates = [60, 50, 30, 25, 24, 15];
const encodeSpeeds: Option<EncodeSpeed>[] = [['faster', 'Faster'], ['balanced', 'Balanced'], ['smaller', 'Smaller file']];

function PlaySpeed({ edit, onEdit }: Edited) {
  return <Pick label="Play speed" value={edit.speed ?? 1} options={speeds} onChange={(speed) => onEdit({ speed })} />;
}
function Fades({ edit, onEdit, disabled }: Edited & { disabled?: boolean }) {
  return <>
    <Pick label="Fade in" value={edit.fadeIn ?? 0} options={fades} disabled={disabled} onChange={(fadeIn) => onEdit({ fadeIn })} />
    <Pick label="Fade out" value={edit.fadeOut ?? 0} options={fades} disabled={disabled} onChange={(fadeOut) => onEdit({ fadeOut })} />
  </>;
}
type Edited = { edit: FileEdit; onEdit: (change: Partial<FileEdit>) => void };

/** kbps from "2.7 Mbps", "900 kbps" or a bare number, which means Mbps. Null when it is not a rate. */
export function parseRate(text: string): number | null {
  const found = /^\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*(k|m)?/i.exec(text);
  if (!found) return null;
  const rate = Number(found[1]!.replace(',', '.')) * (found[2]?.toLowerCase() === 'k' ? 1 : 1000);
  return rate >= 50 && rate <= 500_000 ? Math.round(rate) : null;
}
export function rateText(kbps: number): string {
  return kbps < 1000 ? `${Math.round(kbps)} kbps` : `${kbps < 99_500 ? Number((kbps / 1000).toFixed(1)) : Math.round(kbps / 1000)} Mbps`;
}

function SoundRate({ choices, source, disabled, onChoose }: { choices: VideoChoices | SoundChoices; source: FileInfo['audio']; disabled: boolean; onChoose: (change: Partial<Choices>) => void }) {
  const now = Math.round(soundRate(choices, choices.quality, source));
  const rates = [...new Set([...audioRates, now])].sort((a, b) => b - a);
  return <Pick label="Data rate" value={now} disabled={disabled} options={rates.map((rate) => [rate, `${rate} kbps`] as const)} onChange={(audioRate) => onChoose({ audioRate })} />;
}

function VideoOptions({ file, edit, choices, tools, count, videoRate, onEdit, onChoose }: OptionsProps<VideoChoices>) {
  const all = count > 1 ? `, all ${count}` : '';
  const soundOnly = isSoundOnly(choices);
  const silent = file.hasAudio === false;
  const codecs = isVideoFormat(choices.format) ? codecsFor(choices.format) : [choices.codec];
  const { width, height } = framedSize(file, edit);
  return <>
    <Group title="This video">
      <PlaySpeed edit={edit} onEdit={onEdit} />
      <Scale label="Volume" value={edit.gain ?? 0} from={-24} to={24} text={gainText(edit.gain ?? 0)} disabled={silent} onChange={(gain) => onEdit({ gain })} />
      <Fades edit={edit} onEdit={onEdit} disabled={silent} />
    </Group>
    <Group title={`Picture${all}`}>
      <Pick label="Size" value={choices.resolution} disabled={soundOnly} onChange={(resolution) => onChoose({ resolution })}
        options={[[undefined, 'Same as file'], ...heights.map((lines) => [lines, lines === 2160 ? '4K' : `${lines}p`, count === 1 && lines >= Math.min(width, height)] as const)]} />
      <Pick label="Frame rate" value={choices.framesPerSecond} disabled={soundOnly} onChange={(framesPerSecond) => onChoose({ framesPerSecond })}
        options={[[undefined, 'Same as file'], ...frameRates.map((rate) => [rate, `${rate} a second`] as const)]} />
      <Pick<VideoCodec> label="Encoder" value={choices.codec} disabled={soundOnly} onChange={(codec) => onChoose({ codec })}
        options={codecs.map((codec) => [codec, codecNames[codec], !canEncode(tools, codec)] as const)} />
      <Words label="Data rate" value={videoRate === null || soundOnly ? '' : rateText(videoRate)} disabled={soundOnly} onCommit={(text) => {
        const rate = parseRate(text);
        if (rate) onChoose({ videoRate: rate });
      }} />
    </Group>
    <Group title={`Sound${all}`}>
      <Pick label="Encoder" value="own" options={[['own', soundEncoder(choices.format)]]} disabled={silent} onChange={() => undefined} />
      <SoundRate source={file.audio} choices={choices} disabled={silent || isLossless(choices.format)} onChoose={onChoose} />
      <Tick label="Even out loudness" checked={choices.evenLoudness} disabled={silent} onChange={(evenLoudness) => onChoose({ evenLoudness })} />
      <Pick label="Channels" value={choices.channels} options={channelChoices} disabled={silent} onChange={(channels) => onChoose({ channels })} />
    </Group>
    <Group title={`File${all}`}>
      <Pick<VideoChoices['colour']> label="Colour" value={choices.colour} options={[['standard', 'Standard'], ['keep', 'Keep HDR', count === 1 && !file.hdr]]} disabled={soundOnly} onChange={(colour) => onChoose({ colour })} />
      <Pick label="Export speed" value={choices.encodeSpeed} options={encodeSpeeds} disabled={soundOnly} onChange={(encodeSpeed) => onChoose({ encodeSpeed })} />
      <Pick label="Subtitles" value={choices.keepSubtitles} options={[[true, 'Keep'], [false, 'Leave out']]} disabled={soundOnly || (count === 1 && !file.hasSubtitles)}
        onChange={(keepSubtitles) => onChoose({ keepSubtitles })} />
      <Tick label="Keep date and place" checked={choices.keepDetails} disabled={soundOnly} onChange={(keepDetails) => onChoose({ keepDetails })} />
    </Group>
  </>;
}

/** Each format carries one sound encoder, so there is nothing else to pick. */
function soundEncoder(format: string): string {
  if (format === 'webm' || format === 'opus') return 'Opus';
  return { mp3: 'MP3', wav: 'PCM', aiff: 'PCM', flac: 'FLAC', ogg: 'Vorbis' }[format] ?? 'AAC';
}

function PictureOptions({ file, edit, choices, count, sideLimit, onEdit, onChoose }: OptionsProps<PictureChoices>) {
  const all = count > 1 ? `, all ${count}` : '';
  const noteId = useId();
  const size = framedSize(file, edit);
  const own = Math.max(size.width, size.height);
  const side = choices.longestSide ?? own;
  const wrong = choices.longestSide !== undefined && choices.longestSide > sideLimit;
  const scale = side / own;
  const saved = `${Math.max(1, Math.round(size.width * scale))} × ${Math.max(1, Math.round(size.height * scale))}`;
  const signed = (value = 0) => value > 0 ? `+${value}` : String(value);
  return <>
    <Group title="This picture">
      <Scale label="Light" from={-100} to={100} value={edit.light ?? 0} text={signed(edit.light)} onChange={(light) => onEdit({ light })} />
      <Scale label="Contrast" from={-100} to={100} value={edit.contrast ?? 0} text={signed(edit.contrast)} onChange={(contrast) => onEdit({ contrast })} />
      <Scale label="Saturation" from={-100} to={100} value={edit.saturation ?? 0} text={signed(edit.saturation)} onChange={(saturation) => onEdit({ saturation })} />
    </Group>
    <Group title={`Size${all}`}>
      <Words label="Longest side" value={choices.longestSide === undefined && count > 1 ? '' : `${side} px`} placeholder="Same as file" invalid={wrong}
        describedBy={wrong ? noteId : undefined} onCommit={(text) => {
          const typed = Number(text.replace(/px|[\s,]/gi, ''));
          if (!text.trim() || typed === own) onChoose({ longestSide: undefined });
          else if (Number.isInteger(typed) && typed > 0) onChoose({ longestSide: Math.min(typed, 999_999) });
        }} />
      <Row label="Saved as">
        {wrong ? <span id={noteId} role="status" className="whitespace-nowrap text-body-md text-error">{longestSideWords(sideLimit)}</span>
          : <span className="whitespace-nowrap text-label-md tabular-nums">{saved}</span>}
      </Row>
    </Group>
    <Group title={`Colour${all}`}>
      <Pick<PictureChoices['profile']> label="Profile" value={choices.profile} options={[['srgb', 'sRGB'], ['p3', 'Display P3'], ['keep', 'Same as file']]} onChange={(profile) => onChoose({ profile })} />
      <Pick<PictureChoices['background']> label="Clear areas" value={choices.background} options={[['white', 'White'], ['black', 'Black']]} disabled={choices.format !== 'jpg'} onChange={(background) => onChoose({ background })} />
    </Group>
    <Group title={`File${all}`}>
      <Tick label="Keep camera details" checked={choices.keepCamera} onChange={(keepCamera) => onChoose({ keepCamera })} />
      <Tick label="Keep place" checked={choices.keepPlace} onChange={(keepPlace) => onChoose({ keepPlace })} />
      <Tick label="Keep copyright" checked={choices.keepCopyright} onChange={(keepCopyright) => onChoose({ keepCopyright })} />
    </Group>
  </>;
}

const sampleRates: Option<number | undefined>[] = [[undefined, 'Same as file'], [48_000, '48 kHz'], [44_100, '44.1 kHz'], [32_000, '32 kHz'], [24_000, '24 kHz'], [16_000, '16 kHz']];

function SoundOptions({ file, edit, choices, count, onEdit, onChoose }: OptionsProps<SoundChoices>) {
  return <>
    <Group title="This sound">
      <PlaySpeed edit={edit} onEdit={onEdit} />
      <Fades edit={edit} onEdit={onEdit} />
    </Group>
    <Group title={count > 1 ? `Sound, all ${count}` : 'Sound'}>
      <SoundRate source={file.audio} choices={choices} disabled={isLossless(choices.format)} onChoose={onChoose} />
      {/* Opus is always 48 kHz. */}
      <Pick label="Sample rate" value={choices.format === 'opus' ? 48_000 : choices.sampleRate} options={sampleRates} disabled={choices.format === 'opus'} onChange={(sampleRate) => onChoose({ sampleRate })} />
      <Pick label="Channels" value={choices.channels} options={channelChoices} onChange={(channels) => onChoose({ channels })} />
    </Group>
    <Group title={count > 1 ? 'Details, this sound' : 'Details'}>
      <Words label="Title" value={edit.title ?? file.title ?? ''} onCommit={(title) => onEdit({ title })} />
      <Words label="Speaker" value={edit.artist ?? file.artist ?? ''} onCommit={(artist) => onEdit({ artist })} />
      <Tick label="Keep cover picture" checked={!!file.hasCover && edit.keepCover !== false} disabled={!file.hasCover} onChange={(keepCover) => onEdit({ keepCover })} />
    </Group>
  </>;
}
