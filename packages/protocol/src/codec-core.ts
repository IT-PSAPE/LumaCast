// Trust-boundary primitives shared by the codecs and the typed decoder
// combinators. Re-exported from './codecs' so the public surface is unchanged.

export interface CodecContext {
  /** Trust boundary, e.g. 'persisted' or 'bundle-archive'. */
  boundary: string;
  /** Calling operation, e.g. 'listCues' or 'readBundleArchive'. */
  operation: string;
  /** Field path within the decoded value ('' for the root). */
  path: string;
}

export class CodecError extends Error {
  readonly boundary: string;
  readonly operation: string;
  readonly fieldPath: string;

  constructor(context: CodecContext, message: string) {
    const location = context.path ? `${context.path}: ` : '';
    super(`[${context.boundary}/${context.operation}] ${location}${message}`);
    this.name = 'CodecError';
    this.boundary = context.boundary;
    this.operation = context.operation;
    this.fieldPath = context.path;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function describe(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

export function fail(context: CodecContext, message: string): never {
  throw new CodecError(context, message);
}

export function child(context: CodecContext, segment: string | number): CodecContext {
  return { ...context, path: context.path ? `${context.path}.${segment}` : String(segment) };
}

export function rejectUnknownKeys(value: Record<string, unknown>, context: CodecContext, known: readonly string[]): void {
  const allowed = new Set(known);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(child(context, key), 'unknown field');
  }
}

/**
 * Promotes a record that a codec has validated (and rejected unknown keys on)
 * to its declared type. Used by the lenient structural codecs below (slide
 * element payloads, bundle manifests, legacy shapes) whose declared types are
 * wider than what is checked field-by-field. Strict, fully-described shapes use
 * the typed combinators in `./decoder` instead and never need this.
 * This and `expectEnum`'s narrowing are the module's only unchecked casts.
 */
export function promoteValidated<T>(value: unknown): T {
  return value as T;
}
