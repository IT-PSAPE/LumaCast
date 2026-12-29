import { expect, it, vi } from 'vitest';
import { heavier, sizeWords, totalBytes } from '../../../../apps/flux/renderer/dialogs/export-options';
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

it('expects no less than an export turned out to be', () => {
  // Written against estimated from every photo: 31 photos of a mixed shoot, sharpened.
  const measured = [
    ['jpeg', 75, 0, 0.97], ['jpeg', 75, 3840, 0.89], ['jpeg', 75, 2048, 0.91], ['jpeg', 75, 1080, 1.08],
    ['jpeg', 90, 0, 1.08], ['jpeg', 90, 3840, 1.15], ['jpeg', 90, 2048, 1.21], ['jpeg', 90, 1080, 1.36],
    ['jpeg', 98, 0, 1.03], ['jpeg', 98, 3840, 1.19], ['jpeg', 98, 2048, 1.32], ['jpeg', 98, 1080, 1.44],
    ['webp', 75, 2048, 0.96], ['webp', 75, 1080, 1.18], ['webp', 90, 0, 1.06], ['webp', 90, 2048, 1.1], ['webp', 90, 1080, 1.17], ['webp', 98, 2048, 1.1], ['webp', 98, 1080, 1.15],
    // 22 phone and camera photos.
    ['png', 90, 0, 0.6], ['png', 90, 2048, 0.72], ['png', 90, 1080, 0.78],
  ] as const;
  for (const [format, quality, edge, real] of measured) {
    const off = heavier({ format, quality, edge }) / real;
    expect(off, `${format} ${quality} ${edge}`).toBeGreaterThan(0.95);
    expect(off, `${format} ${quality} ${edge}`).toBeLessThan(1.2);
  }
});

it('estimates an export from its samples', () => {
  const samples = [{ bytes: 1000, leastBytes: 500, pixels: 100 }, { bytes: 3000, leastBytes: 1500, pixels: 100 }];
  const large = [{ size: 1e6, pixels: 100 }, { size: 1e6, pixels: 400 }];
  expect(totalBytes(samples, large, { format: 'webp', quality: 95, edge: 0 })).toBeCloseTo(11_000);
  expect([sizeWords(850_000), sizeWords(3_440_000), sizeWords(14_200_000), sizeWords(2e9)]).toEqual(['850 KB', '3.4 MB', '14 MB', '2 GB']);
});

it('expects no file larger than its original, unless the least quality makes it so', () => {
  const samples = [{ bytes: 2000, leastBytes: 1000, pixels: 100 }], full = { quality: 100, edge: 0 };
  const photos = [{ size: 9000, pixels: 100 }, { size: 1500, pixels: 100 }, { size: 300, pixels: 100 }];
  // Fits as it is, is held to its original, and stops at the least quality.
  expect(totalBytes(samples, photos, { ...full, format: 'webp' })).toBeCloseTo(2200 + 1500 + 1100);
  expect(totalBytes(samples, photos, { ...full, format: 'png' })).toBeCloseTo(3 * 1400);
  // A quality chosen below the least stays as chosen.
  expect(totalBytes(samples, photos, { ...full, format: 'jpeg', quality: 60 })).toBeCloseTo(3 * 2000);
});
