import type { ObsEventLevel } from './metrics-store';

export { formatBytes } from '@lumacast/kernel';

export function formatNumber(value: number): string {
  return value.toLocaleString();
}

export function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const minutes = Math.floor(sec / 60);
  const remainingSec = sec % 60;
  if (minutes < 60) return `${minutes}m ${remainingSec.toString().padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMin = minutes % 60;
  return `${hours}h ${remainingMin.toString().padStart(2, '0')}m`;
}

export function colorForLevel(level: ObsEventLevel): string {
  switch (level) {
    case 'error': return 'text-error';
    case 'warn': return 'text-warning';
    default: return 'text-secondary';
  }
}

export function lineColor(line: string): string {
  if (line.includes(' ERROR ')) return 'text-error';
  if (line.includes(' WARN ')) return 'text-warning';
  return '';
}
