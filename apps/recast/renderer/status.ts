import type { ArchiveFormat } from '../shared/kinds';
import { capital, countOf, exportProblemWords, noun, timeLeft } from './messages';
import { outcomeOf, type Run } from './store';

export type StatusAction = 'stop' | 'back' | 'show' | 'folder' | 'again' | 'rest';

export interface Status {
  icon?: 'done' | 'stopped' | 'problem';
  title: string;
  text: string;
  /** The last one is the main one. */
  actions: { action: StatusAction; label: string; disabled?: boolean }[];
}

const back = { action: 'back', label: 'Back to Editing' } as const;
const show = { action: 'show', label: 'Show in Finder' } as const;
const folder = { action: 'folder', label: 'Choose Folder' } as const;
const again = { action: 'again', label: 'Try Again' } as const;

export function createLabel(format: ArchiveFormat, count: number): string {
  return format === 'zip' ? 'Create ZIP' : count > 1 ? `Create ${count} GZIP Files` : 'Create GZIP File';
}

function joined(...parts: string[]): string { return parts.filter(Boolean).join(', '); }

function working(run: Run, nameOf: (id: string) => string): Status {
  const stop = { action: 'stop', label: 'Stop' } as const;
  if (run.phase === 'stopping') return { title: 'Stopping…', text: 'Finishing safely', actions: [{ ...stop, disabled: true }] };
  const percent = `${Math.floor(run.fraction * 100)}%`;
  const left = timeLeft(run.secondsLeft);
  const count = run.targets.length;
  const place = Math.max(1, run.targets.indexOf(run.current ?? '') + 1);
  if (run.again && count === 1) return { title: `Trying ${nameOf(run.targets[0]!)} again`, text: joined(percent, left), actions: [stop] };
  if (run.kind === 'archive' && run.format === 'zip') return { title: `Creating ZIP ${percent}`, text: left && capital(left), actions: [stop] };
  if (count === 1) return { title: `Exporting ${percent}`, text: left && capital(left), actions: [stop] };
  return { title: `Exporting ${run.divided ? 'file' : noun(run.kind, 1)} ${place} of ${count}`, text: joined(percent, left), actions: [stop] };
}

/** Results so far. Most files make one; a video can make one for each of its parts. */
function savedCount({ kind, saved }: Run): number { return kind === 'video' ? saved.reduce((sum, { files }) => sum + files, 0) : saved.length; }

/** "3 videos are ready", or the name when there is one file. */
function ready(run: Run): string {
  const made = run.saved.filter((entry) => entry.files > 0);
  const files = made.reduce((sum, entry) => sum + entry.files, 0);
  if (files === 1) return `${made[0]!.name} is ready`;
  if (run.kind === 'archive') return `${countOf('archive', files)} are ready`;
  if (run.kind === 'pdf' && run.format === 'png') return `${countOf('picture', files)} are ready`;
  return `${countOf(run.kind, savedCount(run))} are ready`;
}

/** What the bar says and offers from the start of an export until the person goes back to editing. */
export function statusOf(run: Run, { nameOf, sizeText, platform, short = false, selected }: {
  nameOf: (id: string) => string; sizeText: (bytes: number) => string; platform: 'darwin' | 'win32' | 'linux'; short?: boolean;
  /** The file on screen. When files failed for different reasons, its own is given, and any other comes with a name. */
  selected?: string | null;
}): Status {
  if (run.phase !== 'ended') return working(run, nameOf);
  const archive = run.kind === 'archive';
  const leave = archive ? { ...back, label: 'Back to Files' } : back;
  const reveal = platform === 'darwin' ? show : { ...show, label: platform === 'win32' ? 'Show in Explorer' : 'Show in Folder' };
  const saved = savedCount(run);
  const bytes = run.saved.reduce((sum, entry) => sum + entry.bytes, 0);
  const place = `${sizeText(bytes)}${run.folder ? `, in ${run.folder}` : ''}`;
  const outcome = outcomeOf(run);

  if (outcome === 'done') return { icon: 'done', title: ready(run), text: place, actions: [leave, reveal] };

  if (outcome === 'stopped') {
    if (archive && run.format === 'zip') {
      return { icon: 'stopped', title: 'Archive stopped', text: 'Nothing was saved.', actions: [leave, { action: 'rest', label: 'Create ZIP' }] };
    }
    const left = run.left.length;
    const rest = archive ? createLabel('gz', left) : left === 1 ? `Export ${capital(noun(run.kind, 1))}` : `Export ${left} ${capital(noun(run.kind, left))}`;
    return {
      icon: 'stopped',
      title: saved ? `Export stopped, ${countOf(run.kind, saved)} saved` : 'Export stopped',
      text: saved ? `${left} ${left === 1 ? 'is' : 'are'} left` : 'Nothing was saved.',
      actions: [leave, ...(saved ? [reveal] : []), { action: 'rest', label: rest }],
    };
  }

  const differ = new Set(run.failed.map(({ problem }) => problem)).size > 1;
  const first = (differ && !archive && run.failed.find(({ id }) => id === selected)) || run.failed[0];
  const count = run.failed.length;
  const reason = first!.problem;
  if (archive && run.format === 'zip' && !saved) {
    const text = reason === 'moved' ? `${nameOf(first!.id)} has moved. Remove it, then try again.` : exportProblemWords(reason, run.folder, run.format);
    return {
      icon: 'problem', title: 'The archive could not be created', text,
      actions: reason === 'folder' ? [leave, folder] : reason === 'disk-full' ? [leave, folder, again] : [leave, again],
    };
  }
  const title = outcome === 'some-failed'
    ? `${short ? `${saved} saved` : archive && run.format === 'zip' ? ready(run) : saved === 1 ? `1 ${noun(run.kind, 1)} is ready` : `${countOf(run.kind, saved)} are ready`}, ${count} could not be exported`
    : count === 1 ? `${nameOf(first!.id)} could not be exported` : `None of the ${countOf(run.kind, count)} could be exported`;
  const seen = saved ? [reveal] : [];
  return {
    icon: 'problem', title, text: `${differ && first!.id !== selected ? `${nameOf(first!.id)}: ` : ''}${exportProblemWords(reason, run.folder, run.format)}`,
    actions: reason === 'folder' ? [leave, ...seen, folder]
      : reason === 'disk-full' ? [leave, ...seen, folder, again]
        // Trying the same thing again would only fail again.
        : run.failed.every(({ problem }) => problem === 'moved') || reason === 'took-too-long' || reason === 'size-unreachable' || reason === 'too-large-for-format' ? [again, ...seen, leave]
          : [leave, ...seen, again],
  };
}

/** What a screen reader hears. Whole steps only, so it is not read out at every percent. */
export function spokenStatus(run: Run | null, status: Status | null): string {
  if (!run || !status) return '';
  if (run.phase === 'running') {
    const quarter = Math.floor(run.fraction * 4) * 25;
    const title = status.title.replace(/ \d+%$/, '');
    return quarter > 0 ? `${title}, ${quarter}% done` : title;
  }
  return `${status.title}. ${status.text}`;
}
