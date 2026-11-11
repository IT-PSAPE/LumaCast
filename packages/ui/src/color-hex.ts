const HEX_RE = /^[0-9a-f]+$/;

/**
 * Single source of truth for hex parsing. Accepts an optional leading `#`, 3-
 * or 6-digit RGB and (when `allowAlpha`) 8-digit RGBA, case-insensitively.
 * Returns canonical lowercase `#rrggbb` / `#rrggbbaa`, or null if unparseable.
 */
export function normalizeHex(input: string, allowAlpha = true): string | null {
  const digits = input.trim().replace(/^#/, '').toLowerCase();
  if (!HEX_RE.test(digits)) return null;
  if (digits.length === 3) return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`;
  if (digits.length === 6) return `#${digits}`;
  if (digits.length === 8 && allowAlpha) return `#${digits}`;
  return null;
}
