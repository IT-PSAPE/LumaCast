import { expect, it, vi } from 'vitest';
import { sizeWords, totalBytes } from '../../../../apps/flux/renderer/dialogs/export-options';
import { exportProblem, folderProblem, problemWords } from '../../../../apps/flux/renderer/state/problem';

it('puts known problems into words and keeps the rest out of sight', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sent = (message: string) => new Error(`Error invoking remote method 'command': Error: ${message}`);
  expect(folderProblem(sent('INVALID_DIRECTORY: Choose a folder'))).toBe('This folder is gone. Choose another.');
  expect(folderProblem(sent("ENOENT: no such file or directory, realpath '/x'"))).toBe('This folder is gone. Choose another.');
  expect(problemWords(sent('ENOSPC: no space left on device'))).toBe('The disk is full.');
  expect(log).not.toHaveBeenCalled();
  expect(problemWords(sent('[{"code":"invalid_type","path":["ids"]}]'))).toBeUndefined();
  expect(log).toHaveBeenCalledOnce();
  log.mockRestore();
});

it('names the photo that could not be exported', () => {
  expect(exportProblem({ errors: [{ id: 'a', message: 'a.jpg: the original is not where it was' }] })).toBe('a.jpg: The original is not where it was.');
});

it('estimates an export from its samples', () => {
  expect(totalBytes([{ bytes: 1000, pixels: 100 }], [100, 100])).toBeCloseTo(2000);
  expect(totalBytes([{ bytes: 1000, pixels: 100 }], [400])).toBeLessThan(4000);
  expect([sizeWords(850_000), sizeWords(3_440_000), sizeWords(14_200_000), sizeWords(2e9)]).toEqual(['850 KB', '3.4 MB', '14 MB', '2 GB']);
});
