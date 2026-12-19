const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** Formats a byte count using binary units, whole bytes, and one decimal otherwise. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  if (unit === 0) return `${Math.round(value)} B`;
  const formatted = value >= 1e21 ? value.toExponential(1) : value.toFixed(1);
  return `${formatted} ${BYTE_UNITS[unit]}`;
}
