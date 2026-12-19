import { afterEach, beforeEach, expect, it } from "vitest";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { ExportManager, PhotoService } from "@lumacast/photo-library";

let directory: string;
let service: PhotoService;
const file = (name: string) => path.join(directory, name);

beforeEach(async () => {
  directory = await realpath(await mkdtemp(path.join(tmpdir(), "flux-library-")));
  const image = await sharp({ create: { width: 8, height: 4, channels: 3, background: "#606060" } }).png().toBuffer();
  await Promise.all(["one.png", "two.png"].map((name) => writeFile(file(name), image)));
  service = await PhotoService.open(file("catalog.json"));
});

afterEach(async () => {
  await service?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function importPair() {
  const result = await service.importPaths([file("one.png"), file("two.png")]);
  expect(result.errors).toEqual([]);
  expect(result.imported).toHaveLength(2);
  return result.imported as [string, string];
}

it("imports valid originals once and reports unreadable or unsupported files", async () => {
  await writeFile(file("broken.png"), "not an image");
  await writeFile(file("notes.txt"), "notes");
  const result = await service.importPaths([file("one.png"), file("one.png"), file("broken.png"), file("notes.txt")]);
  expect(result.imported).toHaveLength(1);
  expect(result.errors.map((error) => path.basename(error.path)).sort()).toEqual(["broken.png", "notes.txt"]);
  expect((await service.importPaths([file("one.png")])).imported).toEqual([]);
  expect(service.state().photos).toHaveLength(1);
});

it("preserves crop through tonal edits and restores it when geometry is undone", async () => {
  const [id] = await importPair();
  const crop = { x: 0.25, y: 0, width: 0.5, height: 1 };
  await service.edit([{ id, expectedRevision: 0, patch: { crop } }]);
  await service.edit([{ id, expectedRevision: 1, patch: { exposure: 1 } }]);
  expect(service.photo(id).recipe.crop).toEqual(crop);
  await service.edit([{ id, expectedRevision: 2, patch: { rotation: 1 } }]);
  expect(service.photo(id).recipe.crop).toBeNull();
  await service.history(id, 3, "undo");
  expect(service.photo(id).recipe).toMatchObject({ crop, exposure: 1, rotation: 0 });
  await service.history(id, 4, "redo");
  expect(service.photo(id).recipe).toMatchObject({ crop: null, exposure: 1, rotation: 1 });
});

it("rejects an entire batch when any revision is stale", async () => {
  const [first, second] = await importPair();
  const before = service.state().photos;
  await expect(service.edit([
    { id: first, expectedRevision: 0, patch: { exposure: 2 } },
    { id: second, expectedRevision: 1, patch: { exposure: 2 } },
  ])).rejects.toThrow("CONFLICT");
  expect(service.state().photos).toEqual(before);
});

it("restores removed photos and their edits after reopening the catalog", async () => {
  const [first, second] = await importPair();
  await service.edit([{ id: first, expectedRevision: 0, patch: { exposure: 1 } }]);
  await service.select([first, second]);
  await service.removeFromLibrary([first]);
  expect(service.state().selection).toEqual([second]);
  await access(file("one.png"));
  await service.close();
  service = await PhotoService.open(file("catalog.json"));
  expect(service.removedBatches()[0]?.photoIds).toEqual([first]);
  await service.restoreToLibrary([first]);
  expect(service.photoIds()).toEqual([first, second]);
  expect(service.photo(first)).toMatchObject({ revision: 1, recipe: { exposure: 1 } });
  await service.history(first, 1, "undo");
  expect(service.photo(first).recipe.exposure).toBe(0);
});

it("exports without overwriting and reports individual rendering failures", async () => {
  const [first, second] = await importPair();
  await writeFile(file("one-edited.png"), "existing");
  const exports = new ExportManager(service, async (source) => {
    if (source.endsWith("two.png")) throw new Error("render failed");
    return Buffer.from("rendered");
  });
  const job = await exports.start({ ids: [first, second], directory, format: "png", quality: 90, suffix: "-edited" });
  await exports.idle();
  expect(exports.get(job.id)).toMatchObject({
    status: "completed", done: 2,
    errors: [{ id: second, message: "render failed" }],
  });
  expect(await readFile(file("one-edited.png"), "utf8")).toBe("existing");
  expect(await readFile(file("one-edited-1.png"), "utf8")).toBe("rendered");
});
