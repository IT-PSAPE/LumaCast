import type { ExportedFile, FileInfo, Settings } from '../shared/api';
import { defaultFormat, outputFormats, toolFor, type Category, type Format, type Mode, type Tools } from '../shared/formats';

export type Workspace = 'all' | Category;

export type QueueResult = { mode: Mode; scope: string } & (
  { state: 'working' } | { state: 'error'; message: string } | { state: 'done'; outputs: ExportedFile[] }
);

export interface QueueItem {
  file: FileInfo;
  excluded?: boolean;
  drafts?: Partial<Record<Mode, Settings>>;
  results?: Partial<Record<Mode, QueueResult>>;
  zipResults?: Partial<Record<Workspace, QueueResult>>;
}

export const initialArchive: Settings = { format: 'zip', quality: 75 };

export function choicesFor(file: FileInfo, mode: Mode): readonly Format[] {
  const choices = outputFormats(file.category, mode);
  return file.category === 'video' && file.hasAudio === false
    ? choices.filter((format) => !outputFormats('audio', 'convert').includes(format))
    : choices;
}

export function settingsFor(item: QueueItem, mode: Mode): Settings | undefined {
  const format = defaultFormat(item.file.category, mode, item.file.extension);
  return item.drafts?.[mode] ?? (format ? { format, quality: mode === 'compress' ? 60 : format === 'png' ? 100 : 85 } : undefined);
}

/** An untouched source stays in the edit queue until a meaningful change is requested. */
export function needsEdit({ file, drafts }: QueueItem): boolean {
  const draft = drafts?.edit;
  const defaults = settingsFor({ file }, 'edit');
  if (!draft || !defaults) return true;
  if (draft.format !== defaults.format || draft.quality !== defaults.quality) return false;
  if (file.category === 'image') {
    const crop = draft.crop;
    const cropped = !!crop && (crop.x !== 0 || crop.y !== 0 || crop.width !== file.width || crop.height !== file.height);
    return !cropped && !draft.rotation && (draft.resizeWidth === undefined || draft.resizeWidth === file.width);
  }
  if (file.category === 'audio' || file.category === 'video') {
    return (draft.start === undefined || draft.start === 0) && (draft.end === undefined || draft.end === file.duration);
  }
  if (file.category === 'pdf') {
    return (draft.firstPage === undefined || draft.firstPage === 1) && (draft.lastPage === undefined || draft.lastPage === file.pages);
  }
  return true;
}

export function unavailable(file: FileInfo, mode: Mode, tools: Tools): string | undefined {
  if (mode === 'archive') return undefined;
  if (file.issue) return file.issue;
  if (!outputFormats(file.category, mode).length) return 'This operation is unavailable for this file type. You can create an archive with it.';
  const required = toolFor(file.category, mode);
  if (required && !tools[required]) return required === 'media' ? 'Install FFmpeg and FFprobe, then restart Recast.' : 'Install Ghostscript, then restart Recast.';
  return undefined;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const index = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${['B', 'KB', 'MB', 'GB', 'TB'][index]}`;
}

export function formatTime(seconds: number) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'The operation failed.';
}

export function metadata(file: FileInfo) {
  const parts = [file.extension.toUpperCase() || 'File', formatBytes(file.bytes)];
  if (file.width && file.height) parts.push(`${file.width} × ${file.height}`);
  if (file.duration) parts.push(formatTime(file.duration));
  if (file.pages) parts.push(`${file.pages} ${file.pages === 1 ? 'page' : 'pages'}`);
  return parts.join(' · ');
}
