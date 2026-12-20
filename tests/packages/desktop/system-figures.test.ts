import { expect, it, vi } from 'vitest';
import { createSystemFiguresReader } from '../../../packages/desktop/src/system-figures';

function metric(pid: number, type: string, percentCPUUsage: number, cumulativeCPUUsage = 0) {
  return { pid, type, creationTime: 100, cpu: { percentCPUUsage, cumulativeCPUUsage }, memory: { workingSetSize: 1024 } };
}

it('counts all app processes exactly once including NDI and GPU, across independent polling intervals', async () => {
  const rows = [metric(1, 'Browser', 2), metric(2, 'Tab', 9), metric(3, 'GPU', 3), metric(4, 'Utility', 17.5)];
  const getMainCpuPercent = vi.fn(() => 100);
  let time = 0;
  const deps = { app: { getAppMetrics: () => rows }, getMainCpuPercent, now: () => time, processorCount: 4 };
  const read = createSystemFiguresReader(deps);
  const stream = createSystemFiguresReader(deps);
  expect(await read()).toEqual({ cpuPercent: 31.5, memoryBytes: 4 * 1024 ** 2, diskFreeBytes: null });
  time = 750;
  for (const row of rows) { row.cpu.percentCPUUsage = 0; row.cpu.cumulativeCPUUsage = 0.25; }
  await stream();
  time = 1000;
  rows[3]!.cpu.cumulativeCPUUsage = 1.25;
  expect((await read()).cpuPercent).toBe(50);
  expect(getMainCpuPercent).not.toHaveBeenCalled();
  time = 2000;
  rows[3] = { ...metric(4, 'Utility', 1, 100), creationTime: 200 };
  expect((await read()).cpuPercent).toBe(1);
});

it('uses private resident bytes and includes external media helpers without double-counting Electron rows', async () => {
  let time = 0;
  const rows = [metric(2, 'Browser', 1), metric(3, 'Utility', 1)];
  const readWindowsProcesses = vi.fn(async () => [
    { pid: 2, creationTime: 100, cpuSeconds: time * 0.1, privateWorkingSetBytes: 200_000 },
    { pid: 3, creationTime: 100, cpuSeconds: time * 0.54, privateWorkingSetBytes: 400_000 },
    { pid: 4, creationTime: 100, cpuSeconds: time * 0.36, privateWorkingSetBytes: 140_000 },
  ]);
  const read = createSystemFiguresReader({ app: { getAppMetrics: () => rows }, processorCount: 2,
    now: () => time * 1000, readWindowsProcesses, diskPath: () => 'folder', statfs: async () => ({ bavail: 10, bsize: 4096 }) });
  await read();
  expect(readWindowsProcesses).toHaveBeenCalledWith([2, 3]);
  time = 1;
  expect(await read()).toEqual({ cpuPercent: 50, memoryBytes: 740_000, diskFreeBytes: 40960 });
});

it('falls back per process on older Windows and coalesces simultaneous polls', async () => {
  const app = { getAppMetrics: vi.fn(() => [
    { ...metric(1, 'Browser', 75), memory: { workingSetSize: 500, privateBytes: 800 } },
    { ...metric(2, 'Tab', 26), memory: { workingSetSize: 750, privateBytes: 100 } },
  ]) };
  const read = createSystemFiguresReader({ app, readWindowsProcesses: async () => { throw Error('unavailable'); } });
  const [a, b] = await Promise.all([read(), read()]);
  expect(a).toEqual({ cpuPercent: 100, memoryBytes: 600 * 1024, memoryEstimated: true, diskFreeBytes: null });
  expect(a).toBe(b);
  expect(app.getAppMetrics).toHaveBeenCalledOnce();
});
