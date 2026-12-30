import { formatBytes, formatNames, type MediaFormat } from '@lumacast/media-model';
import type { ExportProblem, FileInfo, FileProblem } from '../shared/api';
import type { Kind } from '../shared/kinds';
import type { ProblemAction } from './stage-contract';

/** Every sentence Recast says about a file or an export, word for word from the design. */

export type WorkKind = Exclude<Kind, 'other'> | 'archive';

const nouns: Record<WorkKind, [one: string, several: string]> = {
  video: ['video', 'videos'], picture: ['picture', 'pictures'], sound: ['sound', 'sounds'],
  pdf: ['PDF', 'PDFs'], data: ['table', 'tables'], archive: ['file', 'files'],
};

export function noun(kind: WorkKind, count: number): string { return nouns[kind][count === 1 ? 0 : 1]; }
export function countOf(kind: WorkKind, count: number): string { return `${count.toLocaleString('en')} ${noun(kind, count)}`; }
export function capital(text: string): string { return text[0]!.toUpperCase() + text.slice(1); }

const small = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

export interface ProblemWords {
  title: string;
  text: string;
  icon: 'info' | 'warning' | 'lock';
  /** The last one is the main one. */
  actions: { action: ProblemAction; label: string }[];
}

function plainWords(problem: FileProblem, file: FileInfo): [title: string, text: string] {
  switch (problem.code) {
    case 'unsupported': return ['Cannot open this file', `${file.name} is a kind of file Recast cannot convert. It can go in an archive.`];
    case 'moved': return ['File moved or changed', 'Find it again, or remove it.'];
    case 'damaged-picture': return ['Cannot open this picture', 'It is damaged, or saved in a way Recast does not know.'];
    case 'picture-too-large': return ['This picture is too large', 'Recast opens pictures up to 100 megapixels.'];
    case 'nothing-to-play': return ['No video or sound found', 'This file has nothing Recast can convert.'];
    case 'needs-ffmpeg': return [file.kind === 'sound' ? 'Sound needs FFmpeg' : 'Video needs FFmpeg', 'FFmpeg is a free app that Recast uses for video and sound. Install it, then check again.'];
    case 'locked-pdf': return ['Locked or damaged PDF', 'If it has a password, save a copy without one, then open the copy.'];
    case 'pdf-too-large': return ['This PDF is too large', 'Recast opens PDFs up to 128 MB.'];
    case 'data-too-large': return ['This file is too large', 'Recast opens data files up to 16 MB.'];
    case 'empty-table': return ['This table is empty', 'There are no rows to convert.'];
    case 'uneven-rows': return ['The rows do not match', `Row ${problem.row} has ${problem.values} ${problem.values === 1 ? 'value' : 'values'} and the first row has ${problem.expected}.`];
    case 'quote-mark': return ['A quote mark is out of place', `Check the quote marks in row ${problem.row}.`];
    case 'not-utf8': return ['Cannot read this text', 'Save the file as UTF-8, then open it again.'];
    case 'broken-json': return ['Cannot read this JSON', problem.line ? `Something is missing or out of place on line ${problem.line}.` : 'Something is missing or out of place.'];
    case 'not-a-table': return ['This JSON is not a table', 'Recast converts one record, or a list of records.'];
  }
}

/** `others` counts the other open files that can still be exported. */
export function problemWords(file: FileInfo, others = 0, toolCheck?: 'checking' | 'still-missing'): ProblemWords | null {
  const problem = file.problem ?? (file.kind === 'other' ? { code: 'unsupported' as const } : undefined);
  if (!problem) return null;
  const [title, text] = plainWords(problem, file);
  if (problem.code === 'needs-ffmpeg') {
    return {
      title, icon: 'info',
      text: toolCheck === 'still-missing' ? 'FFmpeg was not found. When the install has finished, check again.' : text,
      actions: [{ action: 'install-ffmpeg', label: 'How to Install' }, { action: 'check-again', label: 'Check Again' }],
    };
  }
  const rest = others === 0 ? '' : ` The other ${others === 1 ? 'one' : small[others] ?? others} can still be exported.`;
  return {
    title, text: text + rest,
    icon: problem.code === 'unsupported' ? 'info' : problem.code === 'locked-pdf' ? 'lock' : 'warning',
    actions: problem.code === 'moved' ? [{ action: 'remove', label: 'Remove' }, { action: 'find', label: 'Find It' }]
      : [{ action: 'archive', label: 'Archive It' }, others > 0 ? { action: 'remove', label: 'Remove' } : { action: 'open-another', label: 'Open Another' }],
  };
}

export function exportProblemWords(problem: ExportProblem, folder: string, format: string): string {
  switch (problem) {
    case 'took-too-long': return 'It took too long. Try a smaller size.';
    case 'disk-full': return 'The disk is full.';
    case 'folder': return `Recast cannot save in ${folder || 'this folder'}. Choose another folder.`;
    case 'moved': return 'The file has moved or changed. Open it again.';
    case 'too-much-text': return 'There is too much text. Leave some pages out.';
    case 'empty-result': return 'Nothing came out. Try another format.';
    case 'needs-ffmpeg': return 'Video and sound need FFmpeg.';
    case 'needs-ghostscript': return 'This needs Ghostscript.';
    case 'size-unreachable': return 'It cannot be made that small. Try a larger size.';
    case 'too-large-for-format': return `This picture is too large for ${formatNames[format as MediaFormat] ?? 'this format'}. Try another format.`;
    case 'other': return 'Something went wrong. Try again.';
  }
}

export const blockedWords = {
  'same-names': 'JSON needs a different name for every column',
  'large-table': 'This table is too large to convert',
  'many-pages': 'Keep 100 pages or fewer to save pictures',
  'no-text': 'This PDF is pictures only, with no text to save',
  'needs-ghostscript': 'Leaving pages out needs Ghostscript',
} as const;
export type BlockedReason = keyof typeof blockedWords;

/** The same for a file that is not on screen, so the words name it. */
export function blockedElsewhere(reason: string, { name, kind }: FileInfo): string | null {
  switch (reason) {
    case 'nothing-kept': return `No ${kind === 'data' ? 'columns' : 'pages'} kept in ${name}`;
    case 'times': return `Set the end after the start in ${name}`;
    case 'same-names': return `JSON needs a different name for every column in ${name}`;
    case 'large-table': return `${name} is too large to convert`;
    case 'many-pages': return `Keep 100 pages or fewer in ${name}`;
    case 'no-text': return `${name} is pictures only, with no text to save`;
    case 'needs-ghostscript': return `Leaving pages out of ${name} needs Ghostscript`;
    default: return null;
  }
}

export function longestSideWords(most: number): string { return `Enter 1 to ${most.toLocaleString('en')} px`; }
export function smallestWords(size: string): string { return `Smallest is about ${size}`; }

export interface Notice { title: string; text: string; action?: string }

export function notAddedWords(rejected: readonly FileInfo[], open: WorkKind, openCount: number): Notice {
  return {
    title: rejected.length === 1 ? `${rejected[0]!.name} was not added` : `${rejected.length} files were not added`,
    text: `${capital(noun(open, 2))} are open. Files of one type are converted together.`,
    action: `Archive All ${openCount + rejected.length}`,
  };
}
export const folderWords: Notice = { title: 'Folders cannot be added', text: 'Open the folder and drop the files inside it.' };
export function tooManyWords(count: number): Notice {
  return { title: count === 1 ? '1 file was not added' : `${count.toLocaleString('en')} files were not added`, text: 'Recast works with up to 200 files at a time.' };
}
export function unreadableWords(names: readonly string[]): Notice {
  return names.length === 1 ? { title: `${names[0]} was not added`, text: 'It could not be read.' }
    : { title: `${names.length} files were not added`, text: 'They could not be read.' };
}
export function exportingWords(names: readonly string[]): Notice {
  return { title: names.length === 1 ? `${names[0]} was not added` : `${names.length} files were not added`, text: 'Add files after this export.' };
}
export const closeQuestion: Question = {
  title: 'Close these files?', text: 'Files of different types cannot stay open together.', confirm: 'Close Files',
};
export const goneWords: Notice = { title: 'The folder could not be opened', text: 'It may have moved or been deleted.' };

export interface Question { title: string; text: string; confirm: string; danger?: boolean }

export function removeQuestion(name: string, cropped: boolean): Question {
  return {
    title: `Remove ${name}?`, confirm: 'Remove', danger: true,
    text: `${cropped ? 'Its crop and other changes' : 'Its changes'} will be lost. The original stays on your disk.`,
  };
}
export function openQuestion(kind: WorkKind, changed: number): Question {
  return {
    title: 'Open other files?', confirm: 'Open',
    text: changed === 1 ? `Changes to this ${noun(kind, 1)} will be lost. The original stays on your disk.`
      : `Changes to these ${countOf(kind, changed)} will be lost. The originals stay on your disk.`,
  };
}

/** "Export", "Export 3 Videos", or "Export 3" where there is little room. */
export function exportLabel(kind: WorkKind, count: number, short = false): string {
  if (count <= 1) return 'Export';
  return short ? `Export ${count}` : `Export ${count} ${capital(noun(kind, count))}`;
}

/** "about 6 minutes left", or nothing while it is not known. */
export function timeLeft(seconds: number | undefined): string {
  if (seconds === undefined) return '';
  if (seconds < 55) return `about ${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds left`;
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} left`;
  const hours = Math.round(minutes / 60);
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'} left`;
}

/** Size of an open file. One figure more than for a result, which is only an estimate. */
export function fileSize(bytes: number): string {
  const [value, unit] = formatBytes(bytes).split(' ') as [string, string];
  const step = { KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[unit];
  return step && Number(value) < 100 ? `${Number((bytes / step).toFixed(1))} ${unit}` : `${value} ${unit}`;
}
