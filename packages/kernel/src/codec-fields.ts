// Field-level expectations shared by every codec module.

import { child, describe, fail, isRecord } from './codec-core';
import type { CodecContext } from './codec-core';


export function expectString(value: unknown, context: CodecContext, field: string): string {
  if (typeof value !== 'string') fail(child(context, field), `must be a string, got ${describe(value)}`);
  return value;
}

export function expectFiniteNumber(value: unknown, context: CodecContext, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(child(context, field), `must be a finite number, got ${describe(value)}`);
  }
  return value;
}

export function expectBoolean(value: unknown, context: CodecContext, field: string): boolean {
  if (typeof value !== 'boolean') fail(child(context, field), `must be a boolean, got ${describe(value)}`);
  return value;
}

export function expectArray(value: unknown, context: CodecContext, field: string): unknown[] {
  if (!Array.isArray(value)) fail(child(context, field), `must be an array, got ${describe(value)}`);
  return value;
}

export function expectEnum<T extends string>(value: unknown, context: CodecContext, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(child(context, field), `must be one of [${allowed.join(', ')}], got ${describe(value)}`);
  }
  return value as T;
}

export function expectNullableString(value: unknown, context: CodecContext, field: string): void {
  if (value !== null && value !== undefined && typeof value !== 'string') {
    fail(child(context, field), `must be a string or null, got ${describe(value)}`);
  }
}

export function checkOptionalFields(
  record: Record<string, unknown>,
  context: CodecContext,
  spec: Record<string, 'string' | 'number' | 'boolean' | 'record'>,
): void {
  for (const [field, kind] of Object.entries(spec)) {
    const value = record[field];
    if (value === undefined) continue;
    const ok =
      kind === 'string'
        ? typeof value === 'string'
        : kind === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : kind === 'boolean'
            ? typeof value === 'boolean'
            : isRecord(value);
    if (!ok) fail(child(context, field), `must be a ${kind}, got ${describe(value)}`);
  }
}

/** Parses a persisted JSON column and decodes it; malformed JSON fails with the codec's boundary context. */
export function decodePersisted<T>(
  json: string,
  decodeValue: (value: unknown, context: CodecContext) => T,
  context: CodecContext,
): T {
  if (typeof json !== 'string') fail(context, 'persisted value must be a JSON string');
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    fail(context, `invalid JSON (${(error as Error).message})`);
  }
  return decodeValue(value, context);
}

export function expectNonEmptyString(value: unknown, context: CodecContext, field: string): string {
  const result = expectString(value, context, field);
  if (result.length === 0) fail(child(context, field), 'must be a non-empty string');
  return result;
}
