import { expect, it, vi } from 'vitest';
import type { ExportState } from '../../../apps/recast/main/handlers';
import { leavePage } from '../../../apps/recast/main/page-lifetime';

it('stops the export and closes the files of a page that is gone', async () => {
  let end!: () => void;
  const stop = vi.fn();
  const clear = vi.fn(async () => undefined);
  const exporting: ExportState = { running: { stop, ended: new Promise((resolve) => { end = resolve; }) } };
  let left = false;
  const leaving = leavePage(exporting, { clear }).then(() => { left = true; });
  expect(stop).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(left).toBe(false);
  end();
  await leaving;
  expect(clear).toHaveBeenCalledOnce();
});

it('only closes the files when nothing is exported', async () => {
  const clear = vi.fn(async () => undefined);
  await leavePage({}, { clear });
  expect(clear).toHaveBeenCalledOnce();
});
