/** Shared argument validators for the Stream IPC surface. Each throws the given user-facing message. */

export const MAX_ID_LENGTH = 128;
export const MAX_SOURCE_ID_LENGTH = 256;

export function requireId(value: unknown, message: string, maxLength = MAX_ID_LENGTH): string {
  if (typeof value !== 'string' || value.length > maxLength) throw new Error(message);
  return value;
}

export function requireBoolean(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') throw new Error(message);
  return value;
}

export function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], message: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(message);
  return value as T;
}
