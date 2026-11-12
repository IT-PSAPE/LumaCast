import { child, describe, fail, isRecord, rejectUnknownKeys } from './codec-core';
import type { CodecContext } from './codec-core';

/**
 * Typed decoder combinators for fully-described trust-boundary shapes.
 *
 * A `Decoder<T>` validates an `unknown` and returns a `T` built from the
 * validated parts, so the static type is *derived from the decoder* instead of
 * being asserted with a cast. Declaring `const decodeX: Decoder<X> = object(...)`
 * makes `tsc` reject a decoder that can produce something other than `X`;
 * `tests/packages/protocol/src/decoder.types.test.ts` additionally pins the
 * reverse direction (`Infer<typeof schema>` equals `X`) so a field added to the
 * type but not to the decoder also fails the build.
 *
 * Error text mirrors the hand-written codecs: `<path>: must be a …, got …`.
 */
export type Decoder<T> = (value: unknown, context: CodecContext) => T;
export type Infer<D> = D extends Decoder<infer T> ? T : never;

type Fields = Record<string, Decoder<unknown>>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type InferObject<R extends Fields, O extends Fields> = Simplify<
  { [K in keyof R]: Infer<R[K]> } & { [K in keyof O]?: Infer<O[K]> }
>;

export const string: Decoder<string> = (value, context) => {
  if (typeof value !== 'string') fail(context, `must be a string, got ${describe(value)}`);
  return value;
};

export const nonEmptyString: Decoder<string> = (value, context) => {
  const result = string(value, context);
  if (result.length === 0) fail(context, 'must be a non-empty string');
  return result;
};

export const finiteNumber: Decoder<number> = (value, context) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(context, `must be a finite number, got ${describe(value)}`);
  }
  return value;
};

export const nonNegativeNumber: Decoder<number> = (value, context) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail(context, `must be a non-negative number, got ${describe(value)}`);
  }
  return value;
};

export const boolean: Decoder<boolean> = (value, context) => {
  if (typeof value !== 'boolean') fail(context, `must be a boolean, got ${describe(value)}`);
  return value;
};

/** A free-form object; only "is an object" is checked, not its keys. */
export const record: Decoder<Record<string, unknown>> = (value, context) => {
  if (!isRecord(value)) fail(context, `must be an object, got ${describe(value)}`);
  return value;
};

export function nullable<T>(inner: Decoder<T>): Decoder<T | null> {
  return (value, context) => (value === null ? null : inner(value, context));
}

/** Substitutes `fallback` when the field is absent; use for required-typed fields the wire format has always allowed to be omitted. */
export function defaulted<T>(inner: Decoder<T>, fallback: T): Decoder<T> {
  return (value, context) => (value === undefined ? fallback : inner(value, context));
}

export function enumOf<const T extends readonly string[]>(allowed: T): Decoder<T[number]> {
  return (value, context) => {
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
      fail(context, `must be one of [${allowed.join(', ')}], got ${describe(value)}`);
    }
    return value as T[number];
  };
}

/** Items are reported as `<path>[<index>]`. */
export function arrayOf<T>(item: Decoder<T>): Decoder<T[]> {
  return (value, context) => {
    if (!Array.isArray(value)) fail(context, `must be an array, got ${describe(value)}`);
    return value.map((entry, index) => item(entry, { ...context, path: `${context.path}[${index}]` }));
  };
}

interface ObjectOptions<T> {
  /** Cross-field rules that cannot be expressed per field. Runs after every field decoded. */
  refine?: (value: T, context: CodecContext) => void;
  /** Defaults to rejecting unknown keys, as every RPC input codec does. */
  unknownKeys?: 'reject' | 'ignore';
}

/**
 * `required` fields must be present; `optional` fields may be absent or
 * `undefined` (and are then omitted from the result). Unknown keys are
 * rejected unless `unknownKeys: 'ignore'`.
 */
export function object<R extends Fields = Record<never, never>, O extends Fields = Record<never, never>>(
  spec: { required?: R; optional?: O },
  options: ObjectOptions<InferObject<R, O>> = {},
): Decoder<InferObject<R, O>> {
  const required = (spec.required ?? {}) as Fields;
  const optional = (spec.optional ?? {}) as Fields;
  const known = [...Object.keys(required), ...Object.keys(optional)];
  return (value, context) => {
    if (!isRecord(value)) fail(context, 'must be an object');
    if (options.unknownKeys !== 'ignore') rejectUnknownKeys(value, context, known);
    const result: Record<string, unknown> = {};
    for (const [key, decode] of Object.entries(required)) result[key] = decode(value[key], child(context, key));
    for (const [key, decode] of Object.entries(optional)) {
      if (value[key] !== undefined) result[key] = decode(value[key], child(context, key));
    }
    // `result` was assembled field by field from the decoders above, which is
    // exactly the shape `InferObject` describes; TypeScript cannot follow the
    // dynamic key loop, so this is the combinator's single internal cast.
    const decoded = result as InferObject<R, O>;
    options.refine?.(decoded, context);
    return decoded;
  };
}
