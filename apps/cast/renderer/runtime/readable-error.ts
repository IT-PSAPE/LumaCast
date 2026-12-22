/** Main's own sentence. Electron puts the channel's name in front of what a handler throws. */
export function readableError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return message.replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z]*Error:\s*)?/, '') || 'Unknown error';
}

const shown = new WeakSet<object>();

/** The operator has been told about this failure, so whoever catches it next need not say it again. */
export function markErrorShown(error: unknown): void {
  if (error instanceof Error) shown.add(error);
}

export const wasErrorShown = (error: unknown): boolean => error instanceof Error && shown.has(error);
