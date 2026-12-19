export interface LibraryFailureMessage {
  message: string;
  detail: string;
}

/** What the operator is told before Cast quits because its library cannot be used. */
export function describeLibraryFailure(
  error: unknown,
  context: { appName: string; databasePath: string; logPath: string | null },
): LibraryFailureMessage {
  const source = error instanceof Error ? error : new Error(String(error));
  const code = (source as Error & { code?: unknown }).code;
  const text = `${typeof code === 'string' ? code : ''} ${source.message}`;
  const { appName } = context;
  let message = `${appName} can't use its library and needs to quit.`;
  let advice = source.message;
  if (source.name === 'FutureSchemaVersionError') {
    message = `This library was saved by a newer version of ${appName}.`;
    advice = `Install the latest version of ${appName} to open it.`;
  } else if (/database is locked|SQLITE_BUSY/i.test(text)) {
    message = `${appName} can't open its library because it is in use.`;
    advice = `Quit any other copy of ${appName}, then open it again.`;
  } else if (/ENOSPC|disk is full|SQLITE_FULL/i.test(text)) {
    message = `${appName} can't save its library because the disk is full.`;
    advice = 'Free some disk space, then open it again.';
  } else if (/EACCES|EPERM|EROFS|readonly|read-only/i.test(text)) {
    message = `${appName} can't write to its library.`;
    advice = 'Check that its folder is writable, then open it again.';
  }
  const location = [`Library: ${context.databasePath}`, context.logPath ? `Log: ${context.logPath}` : null]
    .filter(Boolean).join('\n');
  return { message, detail: `${advice}\n\n${location}` };
}
