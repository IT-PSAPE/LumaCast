import type { NdiOutputName } from '@lumacast/protocol';
import type { ObsEventLevel } from '../../contexts/observability-port';
import { OUTPUT_TITLES } from './observability-constants';

export { formatBytes } from '@lumacast/kernel';

/** Fills the window under the page's own header and toolbar, so that only the list scrolls. */
export const VIEW_HEIGHT = 'h-[max(16rem,calc(100dvh-19rem))]';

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

/** `1:05`, or `1:02:05` from an hour on. */
export function formatClock(seconds: number): string {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const pad = (value: number) => String(value).padStart(2, '0');
  return minutes < 60 ? `${minutes}:${pad(whole % 60)}` : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(whole % 60)}`;
}

export function colorForLevel(level: ObsEventLevel): string {
  switch (level) {
    case 'error': return 'text-error';
    case 'warn': return 'text-warning';
    default: return 'text-secondary';
  }
}

/** `rtmp://host/app/key` becomes `rtmp://host/…`: what follows the host can be a stream key, and what precedes it a password. */
export function hideAddresses(text: string): string {
  return text.replace(/\b([a-z][a-z\d+.-]*:\/\/)(?:[^\s/@]*@)?([^\s/?#"'<>]*)([/?#][^\s"'<>]*)?/gi,
    (_match, scheme: string, host: string, rest: string | undefined) => `${scheme}${host}${rest ? '/…' : ''}`);
}

/** `240 ms` below a second, `1.5 s` above it. */
export function formatMilliseconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** Names for details whose key says too little. Any other key is read as words. */
const DETAIL_LABELS: Record<string, string> = { durationMs: 'Lasted', kbps: 'Speed', senderName: 'Sender' };

function words(text: string): string {
  const spaced = text.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function detailValue(key: string, value: unknown): string {
  if (typeof value === 'number') {
    if (key.endsWith('Ms')) return formatMilliseconds(value);
    return key === 'kbps' ? `${formatNumber(value)} kbps` : formatNumber(value);
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value !== 'string') return JSON.stringify(value);
  return key === 'output' ? OUTPUT_TITLES[value as NdiOutputName] ?? value : value;
}

/** An event's details as label and value. Identifiers mean nothing to a reader and are only in the log file. */
export function describeDetails(details: Record<string, unknown> = {}): Array<{ label: string; value: string }> {
  return Object.entries(details)
    .filter(([key, value]) => value !== null && value !== undefined && value !== '' && !/(^i|I)ds?$/.test(key))
    .map(([key, value]) => ({ label: DETAIL_LABELS[key] ?? words(key.replace(/Ms$/, '')), value: detailValue(key, value) }));
}

export function lineColor(line: string): string {
  if (line.includes(' ERROR ')) return 'text-error';
  if (line.includes(' WARN ')) return 'text-warning';
  return '';
}
