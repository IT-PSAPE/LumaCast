import { Fragment, type ReactNode } from 'react';
import { StatusBar } from './status-bar';

// Live figures for the end of a status bar: network, dropped frames, CPU,
// memory, free disk and frame rate. Presentational: the caller measures and
// passes plain numbers. A figure that is `undefined`, `null` or not finite is
// left out (never shown as zero), and dividers only sit between figures that
// are shown. Compose it inside `StatusBar.End`.
//
// Digits are tabular so the text does not shift as values change. Items are
// not live regions: these values change every second or two.

export interface StatusFiguresProps {
  /** Connectivity. Defaults to "online" while `bitrateKbps` is given and is left out otherwise. */
  network?: 'online' | 'offline';
  /** Outgoing bitrate in kbps. Its presence means "streaming": the network text becomes "6,000 kbps". */
  bitrateKbps?: number | null;
  /** Lit signal bars, 0 to 4. Defaults to 4 when online and 0 when offline. */
  signalBars?: 0 | 1 | 2 | 3 | 4;
  /** Dropped frame count. Shown only while streaming and above zero. */
  droppedFrames?: number | null;
  /** Dropped frames as a percentage of all frames, shown beside the count. */
  droppedPercent?: number | null;
  cpuPercent?: number | null;
  memoryBytes?: number | null;
  memoryEstimated?: boolean;
  /** Free space on the volume that matters (for example the recording folder). Left out when not given. */
  diskFreeBytes?: number | null;
  fps?: number | null;
}

/** Rising bars on the 16-unit icon grid. */
const BAR_TOPS = [10.67, 7.33, 4, 0.67] as const;

function Signal({ lit }: { lit: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="size-icon-md shrink-0">
      {BAR_TOPS.map((top, index) => (
        <rect key={top} x={0.67 + index * 4} y={top} width={2.67} height={15.33 - top} opacity={index < lit ? undefined : 0.3} />
      ))}
    </svg>
  );
}

function known(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function formatBytes(bytes: number, base: 1000 | 1024): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= base && unit < units.length - 1) {
    value /= base;
    unit += 1;
  }
  const text = base === 1024 && unit === 2 ? String(Math.round(value * 10) / 10)
    : unit === 0 || value >= 10 ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${units[unit]}`;
}

const kbpsFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function StatusFigures({
  network,
  bitrateKbps,
  signalBars,
  droppedFrames,
  droppedPercent,
  cpuPercent,
  memoryBytes,
  memoryEstimated,
  diskFreeBytes,
  fps,
}: StatusFiguresProps) {
  const streaming = known(bitrateKbps) && network !== 'offline';
  const connectivity = network ?? (streaming ? 'online' : undefined);
  const figures: Array<{ key: string; node: ReactNode }> = [];

  if (connectivity) {
    const offline = connectivity === 'offline';
    const lit = signalBars ?? (offline ? 0 : 4);
    figures.push({
      key: 'network',
      node: (
        <StatusBar.Item tone={offline ? 'error' : 'neutral'} className="shrink-0 tabular-nums">
          <Signal lit={lit} />
          {offline ? 'Offline' : streaming ? `${kbpsFormat.format(bitrateKbps)} kbps` : 'Online'}
        </StatusBar.Item>
      ),
    });
  }
  if (streaming && known(droppedFrames) && droppedFrames > 0) {
    const percent = known(droppedPercent) ? ` (${droppedPercent.toFixed(1)}%)` : '';
    figures.push({
      key: 'dropped',
      node: <StatusBar.Item tone="warning" className="shrink-0 tabular-nums">{`Dropped ${kbpsFormat.format(droppedFrames)}${percent}`}</StatusBar.Item>,
    });
  }
  if (known(cpuPercent)) {
    figures.push({ key: 'cpu', node: <StatusBar.Item className="shrink-0 tabular-nums">{`CPU ${Math.round(cpuPercent * 10) / 10}%`}</StatusBar.Item> });
  }
  if (known(memoryBytes)) {
    const title = memoryEstimated ? 'Estimated memory. Private memory readings were unavailable for some processes.' : undefined;
    figures.push({
      key: 'memory',
      node: <StatusBar.Item className="shrink-0 tabular-nums" title={title}>{`Memory ${memoryEstimated ? '≈' : ''}${formatBytes(memoryBytes, 1024)}`}</StatusBar.Item>,
    });
  }
  if (known(diskFreeBytes)) {
    figures.push({ key: 'disk', node: <StatusBar.Item className="shrink-0 tabular-nums">{`${formatBytes(diskFreeBytes, 1000)} free`}</StatusBar.Item> });
  }
  if (known(fps)) {
    figures.push({ key: 'fps', node: <StatusBar.Item className="shrink-0 tabular-nums">{`${Math.round(fps)} FPS`}</StatusBar.Item> });
  }

  return (
    <>
      {figures.map((figure, index) => (
        <Fragment key={figure.key}>
          {index > 0 ? <StatusBar.Divider /> : null}
          {figure.node}
        </Fragment>
      ))}
    </>
  );
}
