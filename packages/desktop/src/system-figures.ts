import { statfs as nodeStatfs } from 'node:fs/promises';

/**
 * One reading of the machine figures an operator watches: the app's CPU and
 * memory across all of its processes, and optionally the free space of one
 * volume. Pure of Electron: the caller passes `app` (for `getAppMetrics`) so
 * the reader is unit-testable.
 *
 * Meaning matches LumaStream's runtime stats: CPU is the main process plus the
 * renderer ("Tab") and GPU processes, in percent of one core, rounded to 0.1;
 * memory is the summed working set of every app process.
 */
export interface SystemFigures {
  cpuPercent: number;
  memoryBytes: number;
  /** Free bytes on the volume of `diskPath`, or null when no path was given or it cannot be read. */
  diskFreeBytes: number | null;
}

interface AppProcessMetric {
  type: string;
  cpu: { percentCPUUsage: number };
  /** Kilobytes, as Electron reports it. */
  memory: { workingSetSize: number };
}

export interface SystemFiguresDeps {
  app: { getAppMetrics(): AppProcessMetric[] };
  /** CPU of the main process in percent. Defaults to `process.getCPUUsage()`. */
  getMainCpuPercent?: () => number;
  /** Defaults to `fs.promises.statfs`. */
  statfs?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;
  /** Volume to report free space for. Return null to leave disk out. */
  diskPath?: () => string | null;
}

export type SystemFiguresReader = () => Promise<SystemFigures>;

const CPU_CHILD_TYPES = new Set(['Tab', 'GPU']);

export function createSystemFiguresReader(deps: SystemFiguresDeps): SystemFiguresReader {
  const statfs = deps.statfs ?? nodeStatfs;
  const getMainCpuPercent = deps.getMainCpuPercent ?? (() => (process as NodeJS.Process & { getCPUUsage(): { percentCPUUsage: number } }).getCPUUsage().percentCPUUsage);

  return async () => {
    const metrics = deps.app.getAppMetrics();
    const childCpu = metrics
      .filter((metric) => CPU_CHILD_TYPES.has(metric.type))
      .reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0);
    const memoryKb = metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0);

    let diskFreeBytes: number | null = null;
    const diskPath = deps.diskPath?.() ?? null;
    if (diskPath) {
      try {
        const stats = await statfs(diskPath);
        diskFreeBytes = Number(stats.bavail) * Number(stats.bsize);
      } catch {
        diskFreeBytes = null;
      }
    }

    return {
      cpuPercent: Math.round((getMainCpuPercent() + childCpu) * 10) / 10,
      memoryBytes: Math.round(memoryKb * 1024),
      diskFreeBytes,
    };
  };
}
