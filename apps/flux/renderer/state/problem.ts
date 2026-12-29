import type { ExportJob } from '@lumacast/photo-model';

/** What the library, the engine and the system say when something goes wrong, and what the person reads. The first match counts. */
const SAYINGS: readonly [RegExp, string][] = [
  [/INVALID_DIRECTORY/, 'This folder is gone. Choose another.'],
  [/COPY_FOLDER_ON_CARD/, 'The folder for photos from cards is on this card. Choose another.'],
  [/COPY_FOLDER/, 'LumaFlux can’t write to the folder for photos from cards. Choose another.'],
  [/SOURCE_AWAY/, 'The photos can’t be reached. Connect the drive and try again.'],
  [/ENOSPC/, 'The disk is full.'],
  [/EACCES|EPERM|EROFS/, 'LumaFlux may not write in this folder.'],
  [/ENOENT|original is not where it was/, 'The original is not where it was.'],
  [/QUEUE_FULL/, 'Too many exports are waiting. Let one finish first.'],
  [/BUSY: Auto/, 'Auto is already running.'],
  [/No photos to export/, 'There are no photos to export.'],
  [/CONFLICT/, 'The photo was changed at the same time. Try again.'],
  [/ALREADY_IMPORTED|ALREADY_RESTORED/, 'These photos are already here.'],
  [/NOT_FOUND/, 'It is no longer in the library.'],
  [/not supported/, 'This kind of file cannot be opened.'],
  [/Agent roots must be folders/, 'Only folders can be opened to assistants.'],
  [/could not start/, 'The photo engine could not start. Open LumaFlux again.'],
  [/could not be processed/, 'The photo could not be read.'],
];

/** Plain words for an error, or nothing when there is nothing useful to say. Codes and technical text are never shown; they go to the console. */
export function problemWords(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const known = SAYINGS.find(([sign]) => sign.test(message))?.[1];
  if (!known) console.error(error);
  return known;
}

/** The same for a folder to write in: a path that is not there means the folder. */
export const folderProblem = (error: unknown): string | undefined =>
  /ENOENT|ENOTDIR/.test(error instanceof Error ? error.message : '') ? 'This folder is gone. Choose another.' : problemWords(error);

/** And for one that was there a moment ago, where trying again is all there is to do. */
export const awayProblem = (error: unknown): string | undefined =>
  /ENOENT|ENOTDIR|INVALID_DIRECTORY/.test(error instanceof Error ? error.message : '') ? 'The folder can’t be reached. Connect the drive and try again.' : problemWords(error);

/** Which photo went wrong in an export, and why. */
export function exportProblem({ errors }: Pick<ExportJob, 'errors'>): string | undefined {
  const first = errors[0];
  if (!first) return undefined;
  const name = /^[^:]+(?=: )/.exec(first.message)?.[0], why = problemWords(first.message);
  return [name, why].filter(Boolean).join(': ') || undefined;
}
