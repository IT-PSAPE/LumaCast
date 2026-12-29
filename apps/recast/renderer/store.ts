import { isAudioFormat, isLossless, maxLongestSide } from '@lumacast/media-model';
import type { Choices, ExportEvent, ExportProblem, ExportRequest, ExportSummary, FileEdit, FileInfo, Intake, Tools } from '../shared/api';
import { resultCount } from '../shared/parts';
import { changeChoices, choicesForNewFiles, firstChoices, fitToTools, toolsUnknown, type AllChoices } from './choices';
import { cropped, framedSize, likeOther, turned, withShape, type Framed, type ShapeId } from './framing';
import { blockedElsewhere, blockedWords, longestSideWords, type BlockedReason, type WorkKind } from './messages';
import { timesWrong } from './sizes';

export interface Failure { id: string; problem: ExportProblem; detail?: string }

export interface Item extends Framed {
  file: FileInfo;
  /** Saved as it is now. Any change takes this away. */
  saved: boolean;
  failed: boolean;
  /** Goes up when the file on disk is another one, so its pictures are fetched again. */
  version: number;
  opening?: boolean;
}

export interface Run {
  phase: 'running' | 'stopping' | 'ended';
  kind: WorkKind;
  format: string;
  /** Files of this pass, in order. */
  targets: string[];
  /** Some of them make several videos, so on the way it is files that are counted. */
  divided?: boolean;
  /** Trying again after a failure. */
  again: boolean;
  /** Being made right now, in the order they were started. */
  working: string[];
  /** The one of them on screen. It stays there until it is made. */
  current?: string;
  fraction: number;
  secondsLeft?: number;
  /** Results build up over the passes until the person goes back to editing. */
  saved: { id: string; name: string; bytes: number; files: number }[];
  failed: Failure[];
  left: string[];
  stopped: boolean;
  folder: string;
}

export interface State {
  items: Item[];
  selected: string | null;
  archive: boolean;
  choices: AllChoices;
  tools: Tools;
  optionsOpen: boolean;
  /** More files are on their way in. */
  reading: boolean;
  toolCheck?: 'checking' | 'still-missing';
  run: Run | null;
}

export const firstState: State = {
  items: [], selected: null, archive: false, choices: firstChoices, tools: toolsUnknown, optionsOpen: false, reading: false, run: null,
};

export function newItem(file: FileInfo): Item { return { file, edit: {}, shape: 'original', saved: false, failed: false, version: 0 }; }

// What is on screen

/** What the open files are converted as. Null while nothing is open that can be. */
export function workKind(state: State): WorkKind | null {
  if (state.archive) return 'archive';
  const kind = state.items[0]?.file.kind;
  return !kind || kind === 'other' ? null : kind;
}
export function selectedItem(state: State): Item | undefined { return state.items.find((item) => item.file.id === state.selected); }
export function choicesOf(state: State): Choices | null {
  const kind = workKind(state);
  return kind && state.choices[kind];
}
export function isLocked(state: State): boolean { return state.run !== null; }
export function isExporting(state: State): boolean { return state.run !== null && state.run.phase !== 'ended'; }

/** Files that can be exported. An archive takes any file. */
export function usableItems(state: State): Item[] {
  return state.items.filter(({ file, opening }) => !opening && (state.archive || !file.problem));
}

/** What Export covers: the files not saved yet, or all of them when every one is. */
export function exportTargets(state: State): string[] {
  const usable = usableItems(state);
  const left = state.archive ? usable : usable.filter((item) => !item.saved);
  return (left.length ? left : usable).map((item) => item.file.id);
}

/** How many results Export makes. A PDF saved as pictures makes one for every page, and a video one for every part kept apart. */
export function exportCount(state: State): { kind: WorkKind; count: number } | null {
  const choices = choicesOf(state);
  if (!choices) return null;
  const targets = exportTargets(state);
  const chosen = state.items.filter((item) => targets.includes(item.file.id));
  if (choices.kind === 'video') return { kind: 'video', count: chosen.reduce((sum, { file, edit }) => sum + resultCount(edit, file.duration), 0) };
  if (choices.kind !== 'pdf' || choices.format !== 'png') return { kind: choices.kind, count: targets.length };
  return { kind: 'picture', count: chosen.reduce((sum, { file, edit }) => sum + (file.pages ?? 0) - (edit.pagesOut?.length ?? 0), 0) };
}

// Opening files

export interface Opened { state: State; rejected: FileInfo[] }

/** One kind is open at a time. Different kinds that arrive together go in an archive. */
export function openFiles(state: State, intake: Pick<Intake, 'files' | 'alreadyOpen'>, replace = false): Opened {
  const here = (file: FileInfo) => state.items.some((item) => item.file.id === file.id);
  const known = intake.alreadyOpen.filter(here);
  // Main still knows files that were turned away. To the window they are new.
  const files = [...intake.files, ...intake.alreadyOpen.filter((file) => !here(file))];
  if (!files.length && !known.length) return { state, rejected: [] };
  // A lone file that cannot be converted has no row to add to.
  const fresh = replace || state.items.length === 0 || (!state.archive && workKind(state) === null);
  if (!fresh) {
    const kind = state.items[0]!.file.kind;
    const fits = state.archive ? files : files.filter((file) => file.kind === kind);
    const first = fits[0]?.id ?? known[0]?.id ?? state.selected;
    return {
      state: { ...state, items: [...state.items, ...fits.map(newItem)], selected: first },
      rejected: files.filter((file) => !fits.includes(file)),
    };
  }
  const kept = state.items.filter((item) => known.some((file) => file.id === item.file.id)).map((item) => newItem(item.file));
  const items = [...kept, ...files.map(newItem)];
  const kinds = new Set(items.map((item) => item.file.kind));
  return {
    rejected: [],
    state: {
      ...state, items, selected: items[0]?.file.id ?? null, optionsOpen: false, run: null,
      choices: choicesForNewFiles(state.choices),
      archive: (state.archive && !replace) || kinds.size > 1 || (kinds.has('other') && items.length > 1),
    },
  };
}

/** Takes the open files along, with any that were turned away. */
export function toArchive(state: State, more: readonly FileInfo[] = []): State {
  const items = [...state.items, ...more.filter((file) => !state.items.some((item) => item.file.id === file.id)).map(newItem)];
  return { ...state, archive: true, optionsOpen: false, run: null, items, selected: state.selected ?? items[0]?.file.id ?? null };
}

/** Back to converting. Files of several kinds cannot come along. */
export function fromArchive(state: State): { state: State; closed: string[] } {
  const kinds = state.items.filter((item) => !item.opening).map((item) => item.file.kind);
  const one = new Set(kinds).size <= 1 && !(kinds.length > 1 && kinds[0] === 'other');
  return one ? { state: { ...state, archive: false, run: null }, closed: [] }
    : { state: { ...state, archive: false, run: null, items: [], selected: null }, closed: state.items.map((item) => item.file.id) };
}

/** The export without one file. Nothing is left to say once no file in it failed or waits any more. */
function withoutFile(run: Run | null, id: string): Run | null {
  if (!run || run.phase !== 'ended') return run;
  const failed = run.failed.filter((failure) => failure.id !== id);
  const left = run.left.filter((entry) => entry !== id);
  const settled = !failed.length && !left.length && (run.failed.length > 0 || run.left.length > 0);
  return settled ? null : { ...run, failed, left, targets: run.targets.filter((entry) => entry !== id) };
}

export function removeItem(state: State, id: string): State {
  const index = state.items.findIndex((item) => item.file.id === id);
  if (index < 0) return state;
  const items = state.items.filter((item) => item.file.id !== id);
  const selected = state.selected === id ? items[Math.min(index, items.length - 1)]?.file.id ?? null : state.selected;
  return { ...state, items, selected, optionsOpen: state.optionsOpen && items.length > 0, run: items.length ? withoutFile(state.run, id) : null };
}

/** Puts new facts about open files in place. Changes stay unless the file is now a different one. */
export function updateFiles(state: State, files: readonly FileInfo[]): State {
  if (!files.length) return state;
  const found = new Map(files.map((file) => [file.id, file]));
  return {
    ...state,
    items: state.items.map((item) => {
      const file = found.get(item.file.id);
      if (!file) return item;
      const next = { ...item, file, opening: false, saved: false, failed: false, version: item.version + 1 };
      const same = file.problem || item.file.problem?.code === 'needs-ffmpeg'
        || (file.width === item.file.width && file.height === item.file.height && file.duration === item.file.duration
          && file.pages === item.file.pages && file.columns === item.file.columns);
      return same ? next : { ...next, edit: {}, shape: 'original' };
    }),
  };
}

export function setTools(state: State, tools: Tools): State { return { ...state, tools, choices: fitToTools(state.choices, tools) }; }

export function step(state: State, by: number): State {
  const index = state.items.findIndex((item) => item.file.id === state.selected);
  const next = state.items[Math.max(0, Math.min(state.items.length - 1, index + by))];
  return next ? { ...state, selected: next.file.id } : state;
}

// Changes

function changeItem(state: State, id: string, change: (item: Item) => Partial<Item>): State {
  if (isLocked(state)) return state;
  return { ...state, items: state.items.map((item) => item.file.id === id ? { ...item, ...change(item), saved: false, failed: false } : item) };
}

export function editFile(state: State, id: string, change: Partial<FileEdit>): State {
  return changeItem(state, id, (item) => {
    const edit = { ...item.edit, ...change };
    // A crop drawn by hand is not the original shape any more.
    const shape = 'crop' in change && item.shape === 'original' && cropped(item.file, edit) ? 'free' : item.shape;
    return { edit, shape };
  });
}
export function clearShape(state: State, id: string): State {
  return changeItem(state, id, (item) => ({ shape: cropped(item.file, item.edit) ? 'free' : 'original' }));
}
export function chooseShape(state: State, id: string, shape: ShapeId): State { return changeItem(state, id, (item) => withShape(item.file, item.edit, shape)); }
export function turn(state: State, id: string): State { return changeItem(state, id, (item) => turned(item.file, item)); }
export function mirror(state: State, id: string): State {
  return changeItem(state, id, (item) => ({ edit: { ...item.edit, mirrored: !item.edit.mirrored } }));
}

export function cropAll(state: State): State {
  const from = selectedItem(state);
  if (!from || from.file.problem) return state;
  return state.items.reduce((next, item) => item === from || item.file.problem ? next
    : changeItem(next, item.file.id, () => likeOther(from, item.file, item.edit)), state);
}

export function choose(state: State, change: Partial<Choices>): State {
  const kind = workKind(state);
  if (!kind || isLocked(state)) return state;
  return {
    ...state,
    choices: { ...state.choices, [kind]: changeChoices(state.choices[kind], change as never, state.tools) },
    items: state.items.map((item) => item.saved || item.failed ? { ...item, saved: false, failed: false } : item),
  };
}

const still: Partial<Record<keyof FileEdit, unknown>> = {
  rotation: 0, mirrored: false, start: 0, speed: 1, gain: 0, fadeIn: 0, fadeOut: 0, light: 0, contrast: 0, saturation: 0, keepCover: true, headerRow: true,
};

/** Whether closing the file loses work. What was saved as it is now is not lost. */
export function hasChanges({ file, edit, saved }: Item): boolean {
  if (saved) return false;
  return (Object.keys(edit) as (keyof FileEdit)[]).some((key) => {
    const value = edit[key];
    if (value === undefined || value === still[key]) return false;
    if (key === 'crop') return cropped(file, edit);
    // Says nothing without the splits, which count by themselves.
    if (key === 'separate') return false;
    if (key === 'end') return (value as number) < (file.duration ?? Infinity);
    if (key === 'title') return value !== (file.title ?? '');
    if (key === 'artist') return value !== (file.artist ?? '');
    return !Array.isArray(value) || value.length > 0;
  });
}

// Whether Export is possible

export type Block = BlockedReason | 'nothing' | 'opening' | 'nothing-kept' | 'times' | 'longest-side' | 'too-small';

/** What only the window's own measuring knows. */
export interface Measured { tooSmall?: boolean; columnNames?: ReadonlyMap<string, readonly string[]> }

export const largestTable = 2_000_000;

function blockedFile(item: Item, choices: Choices, tools: Tools, measured: Measured): Block | null {
  const { file, edit } = item;
  if (timesWrong(item)) return 'times';
  if (choices.kind === 'pdf') {
    const pages = file.pages ?? 0;
    const kept = pages - (edit.pagesOut?.length ?? 0);
    if (kept <= 0) return 'nothing-kept';
    if (choices.format === 'png' && kept > 100) return 'many-pages';
    if (choices.format === 'txt' && file.hasText === false) return 'no-text';
    if (choices.format === 'pdf' && !tools.ghostscript && (kept < pages || choices.size !== 'original')) return 'needs-ghostscript';
  }
  if (choices.kind === 'data') {
    const columns = (file.columns ?? 0) - (edit.columnsOut?.length ?? 0);
    if (columns <= 0) return 'nothing-kept';
    if ((file.rows ?? 0) * columns > largestTable) return 'large-table';
    const names = edit.headerRow === false ? undefined : measured.columnNames?.get(file.id)?.filter((_, index) => !edit.columnsOut?.includes(index));
    if (choices.format === 'json' && names && new Set(names).size < names.length) return 'same-names';
  }
  return null;
}

export interface Blocked { reason: Block; /** The file it is about, when it is about one. */ file?: FileInfo }

/** Why Export is off, or null. The file on screen speaks first. */
export function blockedBy(state: State, measured: Measured = {}): Blocked | null {
  const choices = choicesOf(state);
  if (state.reading || state.items.some((item) => item.opening)) return { reason: 'opening' };
  const usable = usableItems(state);
  if (!choices || !usable.length) return { reason: 'nothing' };
  if (choices.kind === 'archive') return null;
  const selected = usable.filter((item) => item.file.id === state.selected);
  for (const item of [...selected, ...usable]) {
    const reason = blockedFile(item, choices, state.tools, measured);
    if (reason) return { reason, file: item.file };
  }
  if (choices.kind === 'picture' && choices.longestSide !== undefined && choices.longestSide > longestSideLimit(state)) return { reason: 'longest-side' };
  return measured.tooSmall && 'totalBytes' in choices ? { reason: 'too-small' } : null;
}
export function blocked(state: State, measured?: Measured): Block | null { return blockedBy(state, measured)?.reason ?? null; }

/** What to say by the Export button. Nothing when the control at fault is on screen and says it. */
export function blockWords(state: State, { reason, file }: Blocked, optionsShown: boolean): string | null {
  if (reason === 'longest-side') return optionsShown ? null : `Longest side: ${longestSideWords(longestSideLimit(state)).replace('Enter', 'enter')}`;
  if (file && file.id !== state.selected) return blockedElsewhere(reason, file);
  if (reason === 'nothing-kept') return file?.kind === 'data' ? 'Keep at least one column' : 'Keep at least one page';
  return reason in blockedWords ? blockedWords[reason as BlockedReason] : null;
}

/** The longest side every open picture can take. */
export function longestSideLimit(state: State): number {
  const limits = usableItems(state).map(({ file, edit }) => { const { width, height } = framedSize(file, edit); return maxLongestSide(width / height); });
  return limits.length ? Math.min(...limits) : maxLongestSide(1);
}

// Exporting

/** A typed size is for all open files, so a part of them gets a part of it. */
export function exportRequest(state: State, targets: readonly string[], weightOf: (item: Item) => number): ExportRequest {
  const choices = choicesOf(state)!;
  const usable = usableItems(state);
  const chosen = usable.filter((item) => targets.includes(item.file.id));
  let sent: Choices = choices;
  if ('totalBytes' in choices && choices.totalBytes !== undefined && chosen.length < usable.length) {
    const sum = (items: Item[]) => items.reduce((total, item) => total + weightOf(item), 0);
    sent = { ...choices, totalBytes: Math.max(1, Math.round(choices.totalBytes * sum(chosen) / sum(usable))) };
  }
  return { choices: sent, files: chosen.map(({ file, edit }) => ({ id: file.id, edit: choices.kind === 'archive' ? {} : { keepCover: file.hasCover, ...edit } })) };
}

export function startRun(state: State, targets: string[], again = false): State {
  const choices = choicesOf(state);
  if (!choices) return state;
  const old = state.run;
  return {
    ...state,
    optionsOpen: false,
    items: state.items.map((item) => targets.includes(item.file.id) ? { ...item, failed: false, saved: false } : item),
    run: {
      phase: 'running', kind: choices.kind, format: choices.format, targets, again, working: [], fraction: 0, left: [], stopped: false,
      divided: choices.kind === 'video' && state.items.some(({ file, edit }) => targets.includes(file.id) && resultCount(edit, file.duration) > 1),
      saved: old?.saved ?? [], failed: old?.failed.filter((failure) => !targets.includes(failure.id)) ?? [], folder: old?.folder ?? '',
    },
  };
}

/** A ZIP fails as a whole. Only a file that moved is to blame itself. */
function isToBlame(run: Run, problem: ExportProblem): boolean { return run.kind !== 'archive' || run.format !== 'zip' || problem === 'moved'; }

/**
 * Shows a file until it is made, then the one started last. With several at once, showing each as it starts would
 * leave no time to see any. It never goes back to an earlier file, so neither does "picture 5 of 20".
 */
function follow(state: State, run: Run, working: string[]): State & { run: Run } {
  const newest = working.at(-1);
  const further = newest !== undefined && run.targets.indexOf(newest) > run.targets.indexOf(run.current ?? '');
  const current = further && !working.includes(run.current ?? '') ? newest : run.current;
  const selected = state.archive || current === undefined || current === run.current ? state.selected : current;
  return { ...state, selected, run: { ...run, working, current } };
}

export function exportEvent(state: State, event: ExportEvent): State {
  const { run } = state;
  if (!run || run.phase === 'ended') return state;
  switch (event.type) {
    case 'started': return follow(state, run, [...run.working, event.id]);
    case 'progress': return { ...state, run: { ...run, fraction: Math.max(run.fraction, event.fraction), secondsLeft: event.secondsLeft } };
    case 'saved': {
      const next = follow(state, run, run.working.filter((id) => id !== event.id));
      return {
        ...next,
        items: state.items.map((item) => item.file.id === event.id ? { ...item, saved: true, failed: false } : item),
        run: { ...next.run, saved: [...run.saved.filter((entry) => entry.id !== event.id), { id: event.id, name: event.name, bytes: event.bytes, files: event.files }] },
      };
    }
    case 'failed': {
      const next = follow(state, run, run.working.filter((id) => id !== event.id));
      return {
        ...next,
        items: state.items.map((item) => item.file.id === event.id ? { ...item, failed: isToBlame(run, event.problem), saved: false } : item),
        run: { ...next.run, failed: [...run.failed.filter((entry) => entry.id !== event.id), { id: event.id, problem: event.problem, detail: event.detail }] },
      };
    }
  }
}

export function stopping(state: State): State { return state.run?.phase === 'running' ? { ...state, run: { ...state.run, phase: 'stopping' } } : state; }

export function endRun(state: State, summary: ExportSummary): State {
  const { run } = state;
  if (!run) return state;
  const failed = [...run.failed.filter((entry) => !summary.failed.some(({ id }) => id === entry.id)), ...summary.failed];
  const first = failed.find((failure) => run.targets.includes(failure.id));
  return {
    ...state,
    // The file that failed is the one to look at.
    selected: first && !state.archive ? first.id : state.selected,
    items: state.items.map((item) => {
      const failure = failed.find(({ id }) => id === item.file.id);
      return failure ? { ...item, failed: isToBlame(run, failure.problem), saved: false } : item;
    }),
    run: { ...run, phase: 'ended', failed, left: summary.left, stopped: summary.stopped, folder: summary.folder || run.folder },
  };
}

export function backToEditing(state: State): State { return isExporting(state) ? state : { ...state, run: null }; }

export type Outcome = 'done' | 'stopped' | 'some-failed' | 'all-failed';
export function outcomeOf(run: Run): Outcome {
  if (run.stopped) return 'stopped';
  if (!run.failed.length) return 'done';
  return run.saved.length ? 'some-failed' : 'all-failed';
}

/** Whether the quality slider and the size field have anything to say. */
export function hasQuality(choices: Choices): boolean { return 'quality' in choices && !isLossless(choices.format); }
export function isSoundOnly(choices: Choices): boolean { return choices.kind === 'sound' || (choices.kind === 'video' && isAudioFormat(choices.format)); }

// The store itself

export interface Store { get(): State; set(change: (state: State) => State): void; subscribe(listener: () => void): () => void }

export function createStore(state: State = firstState): Store {
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(change) {
      const next = change(state);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
