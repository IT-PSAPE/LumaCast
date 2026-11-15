// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { MAX_PHOTO_BATCH_SIZE } from "../../../../packages/photo-model/src/model";

const fs = vi.hoisted(() => ({
  readdir: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
}));

vi.mock("node:fs/promises", () => fs);

import { collectImportCandidates } from "../../../../packages/photo-library/src/import-scan";

describe("collectImportCandidates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fs.realpath.mockImplementation(async (input: string) => input);
    fs.stat.mockImplementation(async (input: string) => ({
      isDirectory: () => input === "/import",
    }));
  });

  it("stops after the first photo beyond the import limit", async () => {
    fs.readdir.mockResolvedValue(
      Array.from({ length: MAX_PHOTO_BATCH_SIZE + 3 }, (_, index) => ({
        name: `photo-${index}.jpg`,
        isSymbolicLink: () => false,
      })),
    );

    const result = await collectImportCandidates(["/import"]);

    expect(result.candidates).toHaveLength(MAX_PHOTO_BATCH_SIZE);
    expect(result.candidates.at(-1)).toBe(
      path.join("/import", `photo-${MAX_PHOTO_BATCH_SIZE - 1}.jpg`),
    );
    expect(result.errors).toEqual([
      {
        path: path.join("/import", `photo-${MAX_PHOTO_BATCH_SIZE}.jpg`),
        message: `Import limit: choose at most ${MAX_PHOTO_BATCH_SIZE.toLocaleString("en-US")} photos at a time`,
      },
    ]);
    // One root plus the accepted photos and the single photo that proves overflow.
    expect(fs.realpath).toHaveBeenCalledTimes(MAX_PHOTO_BATCH_SIZE + 2);
    expect(fs.stat).toHaveBeenCalledTimes(MAX_PHOTO_BATCH_SIZE + 2);
  });

  it("accepts an import at the exact limit without an overflow error", async () => {
    fs.readdir.mockResolvedValue(
      Array.from({ length: MAX_PHOTO_BATCH_SIZE }, (_, index) => ({
        name: `photo-${index}.jpg`,
        isSymbolicLink: () => false,
      })),
    );

    const result = await collectImportCandidates(["/import"]);

    expect(result.candidates).toHaveLength(MAX_PHOTO_BATCH_SIZE);
    expect(result.errors).toEqual([]);
  });

  it("skips nested symlinks, deduplicates real paths, and reports unsupported explicit files", async () => {
    const root = "/import";
    const nested = path.join(root, "nested");
    const photo = path.join(nested, "photo.jpg");
    const alias = "/explicit-photo.jpg";
    const unsupported = "/explicit.txt";
    fs.stat.mockImplementation(async (input: string) => ({
      isDirectory: () => input === root || input === nested,
    }));
    fs.readdir
      .mockResolvedValueOnce([
        { name: "nested", isSymbolicLink: () => false },
        { name: "skip.jpg", isSymbolicLink: () => true },
      ])
      .mockResolvedValueOnce([{ name: "photo.jpg", isSymbolicLink: () => false }]);
    fs.realpath.mockImplementation(async (input: string) => input === alias ? photo : input);

    const result = await collectImportCandidates([root, alias, unsupported]);

    expect(result.candidates).toEqual([photo]);
    expect(result.errors).toEqual([
      { path: unsupported, message: expect.stringContaining("Unsupported format") },
    ]);
    expect(fs.realpath).not.toHaveBeenCalledWith(path.join(root, "skip.jpg"));
  });
});
