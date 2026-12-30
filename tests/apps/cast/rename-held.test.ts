import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renameHeld } from '../../../apps/cast/main/rename-held';

let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-rename-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(folder, { recursive: true, force: true }); });

const refusal = (code: string) => Object.assign(new Error(code), { code });

it('waits for a new file that something else still holds', async () => {
  const [from, to] = [path.join(folder, 'new.part'), path.join(folder, 'new.mp4')];
  fs.writeFileSync(from, 'content');
  vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(refusal('EPERM')).mockRejectedValueOnce(refusal('EBUSY'));
  await renameHeld(from, to);
  expect(fs.readFileSync(to, 'utf8')).toBe('content');
  expect(fs.existsSync(from)).toBe(false);
});

it('says at once what waiting cannot help, and gives up on a file that stays held', async () => {
  const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(refusal('ENOSPC'));
  await expect(renameHeld('a', 'b')).rejects.toThrow('ENOSPC');
  expect(rename).toHaveBeenCalledOnce();
  rename.mockClear().mockRejectedValue(refusal('EPERM'));
  await expect(renameHeld('a', 'b')).rejects.toThrow('EPERM');
  expect(rename).toHaveBeenCalledTimes(10);
});
