// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createSystemFiguresReader } from '../../../../packages/desktop/src/system-figures';

const metric = (type: string, cpu: number, kb: number) => ({ type, cpu: { percentCPUUsage: cpu }, memory: { workingSetSize: kb } });
const app = { getAppMetrics: () => [metric('Browser', 90, 100_000), metric('Tab', 4.04, 200_000), metric('GPU', 2.03, 300_000), metric('Utility', 50, 1024)] };

describe('createSystemFiguresReader', () => {
  it('adds the renderer and GPU CPU to the main process and sums every process working set', async () => {
    const read = createSystemFiguresReader({ app, getMainCpuPercent: () => 1.2 });
    expect(await read()).toEqual({ cpuPercent: 7.3, memoryBytes: (100_000 + 200_000 + 300_000 + 1024) * 1024, diskFreeBytes: null });
  });

  it('reports free bytes of the requested volume', async () => {
    const statfs = vi.fn().mockResolvedValue({ bavail: 1000n, bsize: 4096n });
    const read = createSystemFiguresReader({ app, getMainCpuPercent: () => 0, statfs, diskPath: () => '/recordings' });
    expect((await read()).diskFreeBytes).toBe(4_096_000);
    expect(statfs).toHaveBeenCalledWith('/recordings');
  });

  it('leaves disk out when no path is given or the volume cannot be read', async () => {
    const statfs = vi.fn().mockRejectedValue(new Error('ENOENT'));
    const none = createSystemFiguresReader({ app, getMainCpuPercent: () => 0, statfs });
    expect((await none()).diskFreeBytes).toBeNull();
    expect(statfs).not.toHaveBeenCalled();
    const failing = createSystemFiguresReader({ app, getMainCpuPercent: () => 0, statfs, diskPath: () => '/gone' });
    expect((await failing()).diskFreeBytes).toBeNull();
  });
});
