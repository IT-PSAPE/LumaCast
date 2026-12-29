/** What the system and the database say about failures an operator can do something about. */
const SYSTEM_FAILURES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:ENOSPC\b|database or disk is full)/, 'The disk is full. Free some space, then try again.'],
  [/^(?:EACCES|EPERM|EROFS)\b/, 'This computer does not allow access to that file or folder.'],
  [/^ENOENT\b/, 'The file or folder is no longer there.'],
  [/^(?:EBUSY\b|database is locked)/, 'Another program is using the file. Close it, then try again.'],
];

/** Main's own sentence. Electron puts the channel's name in front of what a handler throws. */
export function readableError(error: unknown): string {
  const thrown = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = thrown.replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z]*Error:\s*)?/, '');
  return SYSTEM_FAILURES.find(([pattern]) => pattern.test(message))?.[1] ?? (message || 'Unknown error');
}

const shown = new WeakSet<object>();

/** The operator has been told about this failure, so whoever catches it next need not say it again. */
export function markErrorShown(error: unknown): void {
  if (error instanceof Error) shown.add(error);
}

export const wasErrorShown = (error: unknown): boolean => error instanceof Error && shown.has(error);
