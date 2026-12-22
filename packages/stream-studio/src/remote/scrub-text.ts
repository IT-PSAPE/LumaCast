const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
/** Folders may contain spaces; the last part of a path ends at the first one. */
const POSIX_PATH = /(^|[\s"'(=])\/(?:[^/\n"':]+\/)+[^\s"':)]*/g;
const WINDOWS_PATH = /(?:\b[a-z]:|\\)\\(?:[^\\\n"':]+\\)*[^\s"':)]*/gi;

function collect(value: unknown, minimum: number, into: Set<string>): void {
  if (typeof value === 'string') { if (value.length >= minimum) into.add(value); }
  else if (value && typeof value === 'object') Object.values(value).forEach((entry) => collect(entry, minimum, into));
}

/**
 * Every text in the values, longest first, so a key inside a longer value never leaves its tail behind. Identifiers
 * can be ordinary words (`default`, `system`), so only the longer ones count.
 */
export function secretsIn({ keys, identifiers }: { keys: unknown; identifiers: unknown }): string[] {
  const found = new Set<string>();
  collect(keys, 4, found);
  collect(identifiers, 8, found);
  return [...found].sort((left, right) => right.length - left.length);
}

/** Text that is safe to show on another machine: no known secret, URL or file path. */
export function scrubText(text: string, secrets: readonly string[]): string {
  return secrets.reduce((result, secret) => result.replaceAll(secret, '…'), text)
    .replace(URL_PATTERN, '…').replace(WINDOWS_PATH, '…').replace(POSIX_PATH, '$1…');
}
