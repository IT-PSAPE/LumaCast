/** Electron puts the channel and the error's name before what main said; the window shows only the latter. */
export function plainInvokeError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(message.replace(/^Error invoking remote method '[^']*':\s*(?:\w*Error:\s*)?/, ''));
}
