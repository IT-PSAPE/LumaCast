import { formatTime } from '@lumacast/media-model';
import { Button, cn, Plus, Tooltip, X } from '@lumacast/ui';
import { CheckCircle, Scissors, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FileInfo, RecastApi } from '../shared/api';
import { secondsOfEdit } from '../shared/parts';
import { shapeName } from './framing';
import { fileSize } from './messages';
import { secondsOf, timesWrong } from './sizes';
import type { Item } from './store';
import { Thumbnail } from './Thumbnail';
import { useWideWindow } from './use-media';

const gap = 8;
const fullWidth = 85;
const smallWidth = 72;
/** The part of the row thumbnails may take before they scroll. */
const roomForFiles = 0.63;

interface FilesRowProps {
  api: RecastApi;
  items: readonly Item[];
  selected: string | null;
  locked: boolean;
  canAdd: boolean;
  onSelect: (id: string) => void;
  onStep: (by: number) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}

function detailWords({ detail, pages }: FileInfo): string {
  if (detail === 'drawing') return 'Drawing';
  if (detail === 'first-frame') return 'First frame only';
  return pages ? `First of ${pages} pages` : 'First page only';
}

/** What is known about a file, on one line. */
export function detailLine(file: FileInfo, place: number, count: number, wide: boolean): string {
  const size = fileSize(file.bytes);
  const parts = count > 1 ? [`${place} of ${count}`] : [];
  if (file.problem?.code === 'moved') return parts.join(', ');
  if (file.problem) return [...parts, size].join(', ');
  if (file.detail) parts.push(parts.length ? detailWords(file).replace(/^./, (letter) => letter.toLowerCase()) : detailWords(file));
  if (file.kind === 'picture' && wide && file.width && file.height) parts.push(`${file.width} × ${file.height}`);
  if ((file.kind === 'video' || file.kind === 'sound') && file.duration) parts.push(formatTime(file.duration));
  if (file.kind === 'pdf' && file.pages) parts.push(`${file.pages} ${file.pages === 1 ? 'page' : 'pages'}`);
  if (file.kind === 'data' && file.rows !== undefined) parts.push(`${file.rows.toLocaleString('en')} ${file.rows === 1 ? 'row' : 'rows'}`);
  parts.push(size);
  if (file.pictureLeftOut) parts.push('picture cannot be read');
  if (file.soundLeftOut) parts.push(file.soundLeftOut === 1 ? '1 sound track cannot be read' : `${file.soundLeftOut} sound tracks cannot be read`);
  else if (file.kind === 'video' && file.hasAudio === false) parts.push('no sound');
  return parts.join(', ');
}

/** Width for the thumbnails. It never ends between two of them, so it shows that there are more. */
export function rowWidth(count: number, room: number): number {
  const step = smallWidth + gap;
  if (count * step - gap <= room) return room;
  const part = room % step;
  return part < 16 ? room - part - step + 56 : room - Math.max(0, part - 56);
}

/** The open files, the way to add one, and the name of the one on screen. */
export function FilesRow({ api, items, selected, locked, canAdd, onSelect, onStep, onRemove, onAdd }: FilesRowProps) {
  const wide = useWideWindow();
  const row = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const index = items.findIndex((item) => item.file.id === selected);
  const item = items[index];

  useLayoutEffect(() => {
    const element = row.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, items.length]);

  // The row holds the keyboard: when the focused file goes, the next one takes its place.
  const held = useRef(false);
  useEffect(() => {
    if (held.current && document.activeElement === document.body) list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  }, [items.length, selected]);

  function keyDown(event: KeyboardEvent) {
    const by = { ArrowLeft: -1, ArrowRight: 1, Home: -items.length, End: items.length }[event.key];
    if (by !== undefined) {
      event.preventDefault();
      onStep(by);
      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus());
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected && !locked) {
      event.preventDefault();
      onRemove(selected);
    }
  }

  const small = items.length * (fullWidth + gap) - gap > width * roomForFiles;
  return <div className={cn('shrink-0 pt-5 pb-4', wide ? 'px-6' : 'px-4')}>
    <div ref={row} className="flex h-12 items-center gap-3">
      <div ref={list} role="group" aria-label="Open files" style={{ maxWidth: width ? rowWidth(items.length, width * roomForFiles) : `${roomForFiles * 100}%` }}
        className="flex min-w-0 gap-2 overflow-x-auto [scrollbar-width:none]!"
        onFocus={() => { held.current = true; }} onBlur={(event) => { if (event.relatedTarget) held.current = false; }}>
        {items.map((entry) => <FileTile key={entry.file.id} api={api} item={entry} current={entry.file.id === selected} small={small}
          removable={items.length > 1 && !locked && !entry.opening} onSelect={onSelect} onRemove={onRemove} onKeyDown={keyDown} />)}
      </div>
      <Tooltip content="Add Files"><Button.Icon label="Add Files" disabled={!canAdd} onClick={onAdd}><Plus aria-hidden="true" /></Button.Icon></Tooltip>
      {item ? <div className="ml-auto flex min-w-0 flex-1 flex-col items-end">
        <span className="max-w-full truncate text-label-md" title={item.file.name}>{item.file.name}</span>
        <span className="max-w-full truncate text-body-md tabular-nums text-tertiary">{detailLine(item.file, index + 1, items.length, wide)}</span>
      </div> : null}
    </div>
  </div>;
}

function tileLabel(item: Item): { text: string; cut: boolean } | null {
  const { file, edit, shape } = item;
  if (file.problem || item.opening) return null;
  if (file.kind === 'picture') return shape === 'original' ? null : { text: shape === 'free' ? 'Cropped' : shapeName(shape), cut: false };
  if (!file.duration || (file.kind !== 'video' && file.kind !== 'sound')) return null;
  return { text: formatTime(secondsOf(item)), cut: !timesWrong(item) && secondsOfEdit({ ...edit, speed: 1 }, file.duration) < file.duration };
}

function FileTile({ api, item, current, small, removable, onSelect, onRemove, onKeyDown }: {
  api: RecastApi; item: Item; current: boolean; small: boolean; removable: boolean;
  onSelect: (id: string) => void; onRemove: (id: string) => void; onKeyDown: (event: KeyboardEvent) => void;
}) {
  const { file, saved, failed, version } = item;
  const label = tileLabel(item);
  const problem = failed || !!file.problem;
  const state = problem ? (file.problem ? ', cannot be used' : ', not exported') : saved ? ', saved' : '';
  return <div className={cn('relative h-12 shrink-0', small ? 'w-18' : 'w-21.25')}>
    <button type="button" aria-current={current} aria-label={`${file.name}${state}`} title={file.name} tabIndex={current ? 0 : -1}
      onClick={() => onSelect(file.id)} onKeyDown={onKeyDown}
      className="group relative block size-full cursor-pointer overflow-hidden rounded-container outline-none">
      <Thumbnail api={api} file={file} version={version} className="size-full" />
      <span aria-hidden="true" className={cn('absolute inset-0 rounded-container border-2 border-transparent group-focus-visible:border-focus-ring', current && 'border-brand')} />
      {label ? <span className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded-control bg-black/60 px-1 text-label-sm leading-4 text-white">
        {label.cut && !(small && (saved || problem)) ? <Scissors aria-hidden="true" className="size-2.5" /> : null}{label.text}
      </span> : null}
      {problem ? <Badge className="text-warning"><WarningCircle weight="fill" /></Badge> : saved ? <Badge className="text-success"><CheckCircle weight="fill" /></Badge> : null}
    </button>
    {current && removable ? <button type="button" aria-label={`Remove ${file.name}`} title="Remove" onClick={() => onRemove(file.id)}
      className="absolute top-1 right-1 flex size-4.5 cursor-pointer items-center justify-center rounded-control bg-black/60 text-white outline-none hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-focus-ring">
      <X aria-hidden="true" className="size-icon-sm" />
    </button> : null}
  </div>;
}

function Badge({ className, children }: { className: string; children: ReactNode }) {
  return <span aria-hidden="true" className={cn('absolute right-1 bottom-1 rounded-full bg-primary p-px *:size-3', className)}>{children}</span>;
}
