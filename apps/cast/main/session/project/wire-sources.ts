import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import { SESSION_SOURCE_PREFIX, isMediaLibraryReference, resolveLocalMediaSourcePath } from '../../media-source-path';

// Between machines a media source is a library reference, a web address or a token.
// A path means nothing on another machine and says too much about this one.

/** The encoded file name after the slash is only for people: it is what an import calls a missing file. */
const TOKEN_PATTERN = /^session-source:[0-9a-f]{32}\/[^/\\]{1,2048}$/;
const PORTABLE_PATTERN = /^(?:https?|data|blob):/i;

/** Fields that hold a media source, wherever they are nested. */
const SOURCE_FIELDS: ReadonlySet<string> = new Set(['src']);
/** Fields that hold one inside a bundle import, where `source` is not an ordinary word. */
const BUNDLE_SOURCE_FIELDS: ReadonlySet<string> = new Set(['src', 'source', 'replacementPath']);

function isPortable(source: string): boolean {
  return source === '' || isMediaLibraryReference(source) || TOKEN_PATTERN.test(source) || PORTABLE_PATTERN.test(source);
}

/** The bare file name, encoded. A source that cannot be read as a path is not named: it could reveal the whole of one. */
function fileNameOf(source: string): string {
  const filePath = resolveLocalMediaSourcePath(source) ?? (path.win32.isAbsolute(source) ? source : null);
  if (!filePath) return 'file';
  try {
    return encodeURIComponent(path.win32.basename(filePath)).slice(0, 2048) || 'file';
  } catch {
    return 'file';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function mapSources(value: unknown, fields: ReadonlySet<string>, map: (source: string) => string): unknown {
  if (Array.isArray(value)) {
    const mapped = value.map((entry) => mapSources(entry, fields, map));
    return mapped.some((entry, index) => entry !== value[index]) ? mapped : value;
  }
  if (!isPlainObject(value)) return value;
  let next = value;
  for (const [key, entry] of Object.entries(value)) {
    // Thumbnails are files in this machine's own cache.
    const mapped = key === 'thumbnailSrc'
      ? undefined
      : fields.has(key) && typeof entry === 'string' ? map(entry) : mapSources(entry, fields, map);
    if (mapped === entry) continue;
    if (next === value) next = { ...value };
    if (key === 'thumbnailSrc') delete next[key];
    else next[key] = mapped;
  }
  return next;
}

/** An import calls a missing file `media:<source>` when it asks for, and reports, what stands in for it. */
function mapConnectionKeys(value: unknown, list: 'connections' | 'pending', map: (source: string) => string): unknown {
  if (!isPlainObject(value) || !Array.isArray(value[list])) return value;
  return {
    ...value,
    [list]: value[list].map((entry: unknown) => (
      isPlainObject(entry) && typeof entry.key === 'string' && entry.key.startsWith('media:')
        ? { ...entry, key: `media:${map(entry.key.slice('media:'.length))}` }
        : entry
    )),
  };
}

/** Every operation keeps its sources in named fields except `updateMediaAssetSrc`, which takes one by position. */
function mapArguments(operation: string, args: readonly unknown[], map: (source: string) => string): unknown[] {
  if (operation === 'finalizeImportBundle') {
    return args.map((arg) => mapConnectionKeys(mapSources(arg, BUNDLE_SOURCE_FIELDS, map), 'connections', map));
  }
  return args.map((arg, index) => (
    operation === 'updateMediaAssetSrc' && index === 1 && typeof arg === 'string' ? map(arg) : mapSources(arg, SOURCE_FIELDS, map)
  ));
}

/** Refuses anything a peer must never send: a path would make this machine read one of its own files. */
export function assertPortableSources<T>(value: T): T {
  mapSources(value, SOURCE_FIELDS, (source) => {
    if (!isPortable(source)) throw new Error('A session change may not refer to a file on another computer.');
    return source;
  });
  return value;
}

/** Translates one machine's sources to their session form and back, unchanged, for as long as the session lasts. */
export class SessionSources {
  readonly #key = randomBytes(32);
  readonly #originals = new Map<string, string>();

  toWire<T>(value: T): T {
    const map = (source: string) => this.#tokenFor(source);
    return mapConnectionKeys(mapSources(value, SOURCE_FIELDS, map), 'pending', map) as T;
  }

  argumentsToWire(operation: string, args: readonly unknown[]): unknown[] {
    return mapArguments(operation, args, (source) => this.#tokenFor(source));
  }

  fromWire<T>(value: T): T {
    return mapSources(value, SOURCE_FIELDS, (source) => this.#sourceFor(source)) as T;
  }

  argumentsFromWire(operation: string, args: readonly unknown[]): unknown[] {
    return mapArguments(operation, args, (source) => this.#sourceFor(source));
  }

  #tokenFor(source: string): string {
    if (isPortable(source)) return source;
    const digest = createHmac('sha256', this.#key).update(source).digest('hex').slice(0, 32);
    const token = `${SESSION_SOURCE_PREFIX}${digest}/${fileNameOf(source)}`;
    this.#originals.set(token, source);
    return token;
  }

  #sourceFor(source: string): string {
    // A token this machine did not issue came from an earlier host, whose copy it is stored in.
    if (isPortable(source)) return this.#originals.get(source) ?? source;
    throw new Error('A session change may not refer to a file on another computer.');
  }
}

/** The library files a write refers to, which the host needs before the write can. */
export function libraryReferences(operation: string, args: readonly unknown[]): Set<string> {
  const references = new Set<string>();
  mapArguments(operation, args, (source) => {
    if (isMediaLibraryReference(source)) references.add(source);
    return source;
  });
  return references;
}
