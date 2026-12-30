import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { popupApplicationMenu } from '@lumacast/desktop';
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent, type OpenDialogOptions, powerSaveBlocker } from 'electron';
import { channels, type ExportEvent, type Intake } from '../shared/api';
import { inputs, type Kind } from '../shared/kinds';
import type { ExportReply } from './export-reply';
import { runExport } from './export-queue';
import type { FolderMemory } from './folder-memory';
import type { HandedFiles } from './handed-files';
import { planJobs } from './jobs';
import type { Leftovers } from './leftovers';
import type { Measures } from './measures';
import type { OpenFile, OpenFiles } from './open-files';
import type { PdfReader } from './pages';
import type { Previews } from './previews';
import { installPages, type Toolbox } from './tools';
import { checkChoices, checkEdit, checkExport, checkId, checkIds, numberIn, wholeIn } from './validate';

const kindNames: Record<Exclude<Kind, 'other'>, string> = { picture: 'Pictures', video: 'Videos', sound: 'Sound', pdf: 'PDFs', data: 'Tables' };
const allFiles = { name: 'All Files', extensions: ['*'] };
const nothing: Intake = { files: [], tooMany: 0, folders: 0, unreadable: [], alreadyOpen: [] };
/** Far more than fits, so the window can still say how many were left out. */
const mostDropped = 100_000;

function pickerOptions(kind?: unknown): OpenDialogOptions {
  if (kind !== undefined && kind !== 'other' && (typeof kind !== 'string' || !Object.hasOwn(kindNames, kind))) throw new Error('Not a kind of file.');
  const known = kind === undefined || kind === 'other' ? undefined : kind as keyof typeof kindNames;
  return {
    properties: ['openFile', 'multiSelections'],
    filters: known ? [{ name: kindNames[known], extensions: [...inputs[known]] }, allFiles] : [allFiles],
  };
}

export interface Workspace {
  files: OpenFiles;
  tools: Toolbox;
  pdfs: PdfReader;
  previews: Previews;
  measures: Measures;
  folder: FolderMemory;
  leftovers: Leftovers;
  handed: HandedFiles;
}

let announced = 0;

/** Tells the window what is about to be read, which can take a while for a large drop. Answers with the message's number. */
async function announce(owner: BrowserWindow, paths: readonly string[]): Promise<number | undefined> {
  for (const file of paths) {
    const found = await stat(file).catch(() => undefined);
    if (!found?.isFile()) continue;
    if (owner.isDestroyed()) return;
    announced += 1;
    owner.webContents.send(channels.reading, { name: path.basename(file), bytes: found.size, count: paths.length, number: announced });
    return announced;
  }
}

/** The export in progress, for the way out of the app. */
export interface ExportState {
  running?: { stop: () => void; ended: Promise<void> };
}

export function registerHandlers(workspace: Workspace, exporting: ExportState, assertWindow: (event: IpcMainInvokeEvent) => BrowserWindow) {
  const { files, tools, pdfs, previews, measures, folder, leftovers, handed } = workspace;
  let saved: string[] = [];

  const handle = (channel: string, work: (owner: BrowserWindow, ...values: unknown[]) => unknown) =>
    ipcMain.handle(channel, (event, ...values: unknown[]) => work(assertWindow(event), ...values));

  /** Adds files to the open ones. */
  const open = async (owner: BrowserWindow, paths: readonly string[]): Promise<Intake> => {
    const chosen = paths.slice(0, mostDropped);
    const reading = await announce(owner, chosen);
    return { ...await files.add(chosen), reading };
  };

  /** For previews: a file that was removed or cannot be shown gives null. */
  const show = <T>(channel: string, make: (file: OpenFile, ...values: unknown[]) => Promise<T | null>) =>
    handle(channel, async (_owner, id, ...values) => {
      const file = files.get(checkId(id));
      if (!file) return null;
      try { return await make(file, ...values); }
      catch (error) {
        if (!file.closed.signal.aborted) console.warn(`[recast] ${channel} failed`, error instanceof Error ? error.name : '');
        return null;
      }
    });
  const range = (file: OpenFile, start: unknown, end: unknown): [number, number] => {
    const length = file.info.duration ?? Number.MAX_SAFE_INTEGER;
    const from = numberIn(start, 0, length, 'start');
    const to = Math.min(length, numberIn(end, 0, length + 1, 'end'));
    if (from >= to) throw new Error('The end must be after the start.');
    return [from, to];
  };

  handle(channels.menu, (owner, x, y) => popupApplicationMenu(owner, numberIn(x, 0, 100_000, 'place'), numberIn(y, 0, 100_000, 'place')));
  handle(channels.tools, async () => {
    await tools.ready;
    return tools.available;
  });
  handle(channels.checkTools, async () => {
    await tools.find();
    return { tools: tools.available, files: tools.media ? await files.reread('needs-ffmpeg') : [] };
  });
  handle(channels.installPage, async (_owner, tool) => {
    if (tool !== 'ffmpeg' && tool !== 'ghostscript') throw new Error('Not a tool Recast uses.');
    await shell.openExternal(installPages[tool]);
  });

  handle(channels.pick, async (owner, kind) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(owner, pickerOptions(kind));
    if (canceled) return nothing;
    const reading = await announce(owner, filePaths);
    return { ...await files.add(filePaths, kind === undefined), reading };
  });
  handle(channels.drop, async (owner, paths) => {
    if (!Array.isArray(paths) || !paths.every((file) => typeof file === 'string' && path.isAbsolute(file))) throw new Error('Not a list of files.');
    return open(owner, paths as string[]);
  });
  handle(channels.takeHanded, (owner) => {
    const paths = handed.take();
    return paths.length ? open(owner, paths) : null;
  });
  handle(channels.remove, (_owner, ids) => files.remove(checkIds(ids)));
  handle(channels.recheck, () => files.recheck());
  handle(channels.find, async (owner, id) => {
    const file = files.get(checkId(id));
    if (!file) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
      ...pickerOptions(file.info.kind), properties: ['openFile'], defaultPath: path.dirname(file.path),
    });
    return canceled || !filePaths[0] ? null : files.relink(file.id, filePaths[0]);
  });

  show(channels.thumbnail, (file) => previews.thumbnail(file));
  show(channels.picture, (file, edge, at) => previews.picture(file, wholeIn(edge, 16, 8192, 'size'),
    at === undefined ? 0 : numberIn(at, 0, (file.info.duration ?? 0) + 1, 'time')));
  show(channels.strip, (file, start, end, count) => previews.strip(file, ...range(file, start, end), wholeIn(count, 1, 200, 'pictures')));
  show(channels.wave, (file, start, end, points) => previews.wave(file, ...range(file, start, end), wholeIn(points, 1, 20_000, 'points')));
  show(channels.page, (file, page, edge) => previews.page(file, wholeIn(page, 1, 1_000_000, 'page'), wholeIn(edge, 16, 4096, 'size')));
  show(channels.table, (file) => previews.table(file));
  show(channels.curve, async (file, edit, value) => {
    const choices = checkChoices(value);
    return choices.kind === 'video' && tools.canMake(choices) ? measures.curve(file, checkEdit(edit, file.info), choices) : null;
  });
  show(channels.measure, async (file, edit, value) => {
    const choices = checkChoices(value);
    if (choices.kind === 'pdf') await tools.ready;
    if (choices.kind === 'picture') return measures.picture(file, checkEdit(edit, file.info), choices);
    return choices.kind === 'pdf' ? measures.pdf(file, checkEdit(edit, file.info), choices) : null;
  });

  handle(channels.folder, async (owner) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
      defaultPath: await folder.startingPoint(), buttonLabel: 'Export', properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return null;
    await folder.remember(filePaths[0]);
    return path.basename(filePaths[0]) || filePaths[0];
  });
  handle(channels.export, async (owner, value) => {
    if (exporting.running) throw new Error('An export is already running.');
    const request = checkExport(value, (id) => files.get(id)?.info, (choices) => tools.canMake(choices));
    const { choices } = request;
    const jobs = planJobs(request, (id) => files.get(id)!, {
      tools, pdfs, knownCurve: (file, settings, signal) => measures.knownCurve(file, settings, signal),
    });
    const stop = new AbortController();
    let ended!: () => void;
    exporting.running = { stop: () => stop.abort(new Error('The export was stopped.')), ended: new Promise((resolve) => { ended = resolve; }) };
    // A long export should not end because the computer went to sleep.
    const awake = powerSaveBlocker.start('prevent-app-suspension');
    let events = 0;
    const send = (event: ExportEvent) => {
      if (owner.isDestroyed()) return;
      owner.webContents.send(channels.exportEvent, event);
      events += 1;
    };
    try {
      const { summary, paths } = await runExport(jobs, {
        folder: await folder.current(), totalBytes: 'totalBytes' in choices ? choices.totalBytes : undefined, signal: stop.signal, leftovers, send,
      });
      saved = paths;
      return { summary, events } satisfies ExportReply;
    } finally {
      powerSaveBlocker.stop(awake);
      exporting.running = undefined;
      ended();
    }
  });
  handle(channels.stop, async () => {
    const { running } = exporting;
    running?.stop();
    await running?.ended;
  });
  handle(channels.showSaved, async () => {
    for (const file of saved) {
      if (await access(file).then(() => true, () => false)) {
        shell.showItemInFolder(file);
        return true;
      }
    }
    return false;
  });
}
