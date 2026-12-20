import { statfs as nodeStatfs } from 'node:fs/promises';
import { cpus } from 'node:os';

export interface SystemFigures {
  /** Percentage of total CPU capacity across the app's processes. */
  cpuPercent: number;
  memoryBytes: number;
  memoryEstimated?: boolean;
  /** Free bytes on the volume of `diskPath`, or null when it cannot be read. */
  diskFreeBytes: number | null;
}

interface AppProcessMetric {
  pid?: number;
  creationTime?: number;
  type: string;
  cpu: { percentCPUUsage: number; cumulativeCPUUsage?: number };
  /** Kilobytes, as Electron reports them. */
  memory: { workingSetSize: number; privateBytes?: number };
}

interface WindowsProcessSample {
  pid: number;
  creationTime: number;
  cpuSeconds: number;
  privateWorkingSetBytes: number;
}

export interface SystemFiguresDeps {
  app: { getAppMetrics(): AppProcessMetric[] };
  /** Optional Windows private working sets, including the external media helpers. */
  readWindowsProcesses?: (pids: number[]) => Promise<WindowsProcessSample[]>;
  /** Only needed when the Electron snapshot omits the browser process. */
  getMainCpuPercent?: () => number;
  statfs?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;
  diskPath?: () => string | null;
  now?: () => number;
  processorCount?: number;
}

export type SystemFiguresReader = () => Promise<SystemFigures>;

export function createSystemFiguresReader(deps: SystemFiguresDeps): SystemFiguresReader {
  const statfs = deps.statfs ?? nodeStatfs;
  const now = deps.now ?? (() => performance.now());
  const processors = Math.max(1, deps.processorCount ?? cpus().length);
  const mainCpu = deps.getMainCpuPercent ?? (() => process.getCPUUsage().percentCPUUsage);
  let previousTime = 0;
  let previous = new Map<string, number>();

  async function sample(): Promise<SystemFigures> {
    const metrics = deps.app.getAppMetrics();
    const pids = metrics.flatMap((metric) => metric.pid === undefined ? [] : [metric.pid]);
    const native = new Map<number, WindowsProcessSample>();
    if (deps.readWindowsProcesses && pids.length) {
      try {
        for (const row of await deps.readWindowsProcesses(pids)) native.set(row.pid, row);
      } catch { /* Keep Electron figures available if Windows denies the query. */ }
    }

    // getAppMetrics() resets Electron's percentage interval for all consumers.
    // Each reader keeps its own cumulative baseline, including process birth time for PID reuse.
    const time = now();
    const elapsed = (time - previousTime) / 1000;
    const next = new Map<string, number>();
    let cpu = 0;
    let memoryBytes = 0;
    let memoryEstimated = false;
    function addCpu(key: string, seconds: number | undefined, fallback: number) {
      const prior = previous.get(key);
      if (seconds !== undefined && Number.isFinite(seconds)) next.set(key, seconds);
      if (prior !== undefined && seconds !== undefined && seconds >= prior && elapsed > 0 && elapsed < 10) {
        cpu += (seconds - prior) * 100 / (elapsed * processors);
      } else if (Number.isFinite(fallback)) {
        // Electron already normalizes this value by logical processor count.
        cpu += Math.max(0, fallback);
      }
    }
    for (const metric of metrics) {
      const row = metric.pid === undefined ? undefined : native.get(metric.pid);
      if (row) {
        native.delete(row.pid);
        addCpu(`win:${row.pid}:${row.creationTime}`, row.cpuSeconds, metric.cpu.percentCPUUsage);
        memoryBytes += row.privateWorkingSetBytes;
      } else {
        addCpu(`electron:${metric.pid}:${metric.creationTime}`, metric.pid === undefined ? undefined : metric.cpu.cumulativeCPUUsage, metric.cpu.percentCPUUsage);
        const { privateBytes, workingSetSize } = metric.memory;
        // On older Windows releases private commit and resident memory are upper bounds.
        memoryEstimated ||= privateBytes !== undefined || !!deps.readWindowsProcesses;
        memoryBytes += Math.min(privateBytes ?? workingSetSize, workingSetSize) * 1024;
      }
    }
    for (const row of native.values()) {
      addCpu(`win:${row.pid}:${row.creationTime}`, row.cpuSeconds, 0);
      memoryBytes += row.privateWorkingSetBytes;
    }
    if (!metrics.some((metric) => metric.type === 'Browser' || metric.pid === process.pid)) cpu += mainCpu();
    previous = next;
    previousTime = time;

    let diskFreeBytes: number | null = null;
    const diskPath = deps.diskPath?.() ?? null;
    if (diskPath) {
      try {
        const stats = await statfs(diskPath);
        diskFreeBytes = Number(stats.bavail) * Number(stats.bsize);
      } catch { /* Disk figures are optional. */ }
    }
    return {
      cpuPercent: Math.min(100, Math.round(cpu * 10) / 10),
      memoryBytes,
      ...(memoryEstimated && { memoryEstimated }),
      diskFreeBytes,
    };
  }

  let pending: Promise<SystemFigures> | undefined;
  return () => pending ??= sample().finally(() => { pending = undefined; });
}
