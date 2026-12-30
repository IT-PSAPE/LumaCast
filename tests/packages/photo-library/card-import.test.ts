import { mkdir, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Copies } from "../../../packages/photo-library/src/copies";
import { separate } from "./separate-drives";
import { at, fakeEngine, gate, Library, move, until } from "./support";

vi.mock("../../../packages/photo-library/src/drives", async (original) => (await import("./separate-drives")).withDrives(await original()));
beforeEach(() => void (separate.on = true));
afterEach(() => void vi.restoreAllMocks());

const WEEK = 7 * 24 * 3600;
const DAY = "12 May 2026";
async function withCard(count = 3, over: Parameters<typeof Library.create>[0] = {}) {
  const library = await Library.create(over);
  await fill(library, 1, count);
  return library;
}
async function fill(library: Library, from: number, to: number, later = 0) {
  for (let i = from; i <= to; i++) await library.shot(`card/DCIM/100CANON/IMG_${i}.jpg`, { taken: at(later + i), pad: i });
}
const card = (library: Library) => ({ paths: [library.file("card/DCIM")] });
const files = async (library: Library, folder = DAY) => (await readdir(library.file("copies", folder)).catch(() => [])).sort();
const names = (library: Library) => library.state.photos.map((photo) => photo.name);

it("copies the photos of a card, so that it can be emptied", async () => {
  const library = await withCard();
  await library.shot("card/DCIM/100CANON/MVI_4.mp4");
  expect(await library.run("look_at_import", card(library))).toEqual({ card: true, photos: 3, copyFolder: library.file("copies") });
  const result = await library.run("import_photos", card(library));
  const folder = library.file("copies", DAY);
  expect(result).toMatchObject({ copiedTo: folder, copied: 3, notCopied: 0, otherFiles: 1, errors: [] });
  const original = await stat(library.file("card/DCIM/100CANON/IMG_1.jpg"));
  expect((await stat(path.join(folder, "IMG_1.jpg"))).mtime).toEqual(original.mtime);
  await rm(library.file("card"), { recursive: true });
  await library.commands.originals.check();
  expect(library.state.shoots).toMatchObject([{ name: DAY, folder }]);
  expect(library.state.photos.map((photo) => [photo.path, photo.missing])).toEqual([1, 2, 3].map((i) => [path.join(folder, `IMG_${i}.jpg`), undefined]));
});

it("leaves everything else where it is", async () => {
  const library = await withCard();
  await library.shot("stick/Gala/1.jpg", { taken: at(1) });
  const paths = [library.file("stick/Gala")];
  expect(await library.run("look_at_import", { paths })).toMatchObject({ card: false, photos: 0 });
  const result = await library.run("import_photos", { paths });
  expect(result.copiedTo).toBeUndefined();
  expect(library.named("1.jpg").path).toBe(library.file("stick/Gala/1.jpg"));
  // Nor is a camera's folder on the system's own drive a card.
  separate.on = false;
  expect(await library.run("look_at_import", card(library))).toMatchObject({ card: false });
});

it("copies only what is new when a card comes back, and never over another file", async () => {
  const library = await withCard();
  await library.run("import_photos", card(library));
  await fill(library, 4, 5);
  expect(await library.run("import_photos", card(library))).toMatchObject({ copied: 2, notCopied: 0, joined: DAY });
  expect(await library.run("import_photos", card(library))).toMatchObject({ copied: 0, notCopied: 0, otherFiles: 0, imported: [] });
  expect(await files(library)).toHaveLength(5);
  // Emptied and used again on the same day: old names, other photos.
  await rm(library.file("card"), { recursive: true });
  await fill(library, 1, 2, 60);
  const before = await readFile(library.file("copies", DAY, "IMG_1.jpg"), "utf8");
  expect((await library.run("import_photos", card(library))).imported).toHaveLength(2);
  expect(await readFile(library.file("copies", DAY, "IMG_1.jpg"), "utf8")).toBe(before);
  expect(names(library)).toEqual(expect.arrayContaining(["IMG_1-1.jpg", "IMG_2-1.jpg"]));
  // The renamed ones are known again as well.
  expect(await library.run("import_photos", card(library))).toMatchObject({ copied: 0, notCopied: 0, imported: [] });
  expect(await files(library)).toHaveLength(7);
});

it("keeps one name for RAW, JPEG and sidecar", async () => {
  const library = await withCard(0);
  await library.shot("copies/Gala/IMG_1.JPG", { taken: at(WEEK) });
  for (const name of ["IMG_1.CR2", "IMG_1.JPG", "IMG_1.xmp", "IMG_1.CR2.xmp", "IMG_10.xmp"]) await library.shot(`card/DCIM/100CANON/${name}`, { taken: at(1), pad: name.length });
  await library.run("import_photos", { ...card(library), name: "Gala" });
  expect(await files(library, "Gala")).toEqual(["IMG_1-1.CR2", "IMG_1-1.CR2.xmp", "IMG_1-1.JPG", "IMG_1-1.xmp", "IMG_1.JPG"]);
  expect(names(library).sort()).toEqual(["IMG_1-1.CR2", "IMG_1-1.JPG"]);
});

it.each(["the same name", "another name"])("finds the copies of an import that was taken back, under %s", async (name) => {
  const library = await withCard();
  await library.run("import_photos", card(library));
  await library.run("undo");
  expect(names(library)).toEqual([]);
  expect(await files(library)).toHaveLength(3);
  await library.run("import_photos", { ...card(library), ...(name === "another name" && { name: "Gala" }) });
  expect(names(library)).toHaveLength(3);
  expect(library.state.photos.every((photo) => photo.folder === library.file("copies", DAY))).toBe(true);
  expect(await readdir(library.file("copies"))).toEqual([DAY]);
});

it("copies what is gone from the disk, or was read from the card in place", async () => {
  const library = await withCard();
  // As an older version did it.
  separate.on = false;
  await library.run("import_photos", card(library));
  await library.edit("IMG_1.jpg", { exposure: 1 });
  separate.on = true;
  expect(await library.run("import_photos", card(library))).toMatchObject({ copied: 3, notCopied: 0, imported: [] });
  expect(library.named("IMG_1.jpg")).toMatchObject({ path: library.file("copies", DAY, "IMG_1.jpg"), recipe: { exposure: 1 } });
  await rm(library.file("copies", DAY, "IMG_2.jpg"));
  await library.commands.originals.check();
  expect(await library.run("import_photos", card(library))).toMatchObject({ copied: 1, notCopied: 0, found: [library.named("IMG_2.jpg").id] });
  expect(library.named("IMG_2.jpg").missing).toBeUndefined();
});

/** Lets `count` photos be copied; `next` runs before each other one. */
function afterCopies(count: number, next: () => Promise<void>) {
  const real = Copies.prototype.take;
  let taken = 0;
  return vi.spyOn(Copies.prototype, "take").mockImplementation(async function (this: Copies, file) {
    if (++taken > count) await next();
    return real.call(this, file);
  });
}

it("stops at a full disk and goes on when there is room", async () => {
  const library = await withCard(10);
  const full = afterCopies(4, () => Promise.reject(Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" })));
  const result = await library.run("import_photos", card(library));
  expect(result).toMatchObject({ unfinished: true, diskFull: true, errors: [] });
  // Copies that end after the first failure are left out; they are found again.
  expect(result.copied! + result.notCopied!).toBe(10);
  expect(result.otherFiles).toBeUndefined();
  expect(library.state.imports).toMatchObject([{ running: false, copying: true, diskFull: true, done: result.copied, total: 10 }]);
  await library.reopen();
  expect(library.state.imports).toMatchObject([{ diskFull: true }]);
  full.mockRestore();
  expect(await library.run("continue_import", { id: library.state.imports[0]!.id })).toMatchObject({ copied: result.notCopied, notCopied: 0 });
  expect(library.state.imports).toEqual([]);
  expect(names(library)).toHaveLength(10);
  expect(await files(library)).toHaveLength(10);
  expect(library.state.shoots).toHaveLength(1);
});

it("goes on with a card that was pulled, without half a photo", async () => {
  const library = await withCard(10);
  let pulled: Promise<void> | undefined;
  afterCopies(4, () => (pulled ??= move(library.file("card"), library.file("pulled"))));
  expect(await library.run("import_photos", card(library))).toMatchObject({ unfinished: true, errors: [] });
  expect(await files(library)).toHaveLength(names(library).length);
  expect(names(library).length).toBeLessThan(10);
  await library.reopen();
  const { id } = library.state.imports[0]!;
  await expect(library.run("continue_import", { id })).rejects.toThrow("SOURCE_AWAY");
  vi.restoreAllMocks();
  await move(library.file("pulled"), library.file("card"));
  expect(await library.run("continue_import", { id })).toMatchObject({ notCopied: 0 });
  expect(await files(library)).toHaveLength(10);
  expect(names(library)).toHaveLength(10);
});

it("uses what a crash left behind, and clears away the half", async () => {
  const library = await withCard();
  const whole = library.file("card/DCIM/100CANON/IMG_1.jpg"), { atime, mtime } = await stat(whole);
  await mkdir(library.file("copies", DAY), { recursive: true });
  await writeFile(library.file("copies", DAY, "IMG_1.jpg"), await readFile(whole));
  await utimes(library.file("copies", DAY, "IMG_1.jpg"), atime, mtime);
  await writeFile(library.file("copies", DAY, ".lumaflux-copy-1"), "hal");
  await library.run("import_photos", card(library));
  expect(await files(library)).toEqual(["IMG_1.jpg", "IMG_2.jpg", "IMG_3.jpg"]);
  expect(names(library)).toHaveLength(3);
});

it("leaves the copy it is at when the app closes", async () => {
  const library = await withCard(10);
  const { open, opened } = gate();
  const copying = afterCopies(4, () => opened);
  const work = library.run("import_photos", card(library));
  await until(() => library.state.imports[0]?.done === 4);
  await library.commands.close();
  await work;
  await library.start();
  expect(names(library)).toHaveLength(4);
  open();
  // Those that had begun end without leaving a file.
  const begun = await Promise.allSettled(copying.mock.results.map(({ value }) => value as Promise<string>));
  expect(begun.filter(({ status }) => status === "fulfilled")).toHaveLength(4);
  expect(await files(library)).toEqual(names(library).sort());
  // The next start brings the rest, each once.
  copying.mockRestore();
  await library.run("continue_import", { id: library.state.imports[0]!.id });
  expect(await files(library)).toHaveLength(10);
  expect(new Set(names(library)).size).toBe(10);
  expect(names(library)).toHaveLength(10);
});

it("says when the folder for the copies cannot be used, and remembers another", async () => {
  const library = await withCard();
  await writeFile(library.file("copies"), "a file");
  await expect(library.run("import_photos", card(library))).rejects.toThrow("COPY_FOLDER");
  expect(library.state).toMatchObject({ photos: [], shoots: [], imports: [{ running: false }] });
  await expect(library.run("set_copy_folder", { directory: library.file("copies") })).rejects.toThrow("COPY_FOLDER");
  await library.run("set_copy_folder", { directory: library.file("elsewhere") });
  expect(await readdir(library.file("elsewhere"))).toEqual([]);
  await library.run("continue_import", { id: library.state.imports[0]!.id });
  expect(library.named("IMG_1.jpg").folder).toBe(library.file("elsewhere", DAY));
  await library.reopen();
  expect(await library.run("get_copy_folder")).toBe(library.file("elsewhere"));
});

it("stops at once for a signal, whatever the engine is at", async () => {
  let reading = () => {};
  const atEngine = new Promise<void>((resolve) => (reading = resolve));
  const library = await withCard(3, { inspect: async (file) => (reading(), await new Promise((resolve) => setTimeout(resolve, 2000)), fakeEngine().inspect(file)) });
  const stop = new AbortController();
  const work = library.commands.importer.run(card(library), "Assistant", stop.signal);
  await atEngine;
  const stopped = Date.now();
  stop.abort();
  expect(await work).toMatchObject({ cancelled: true, imported: [], notCopied: 3 });
  expect(Date.now() - stopped).toBeLessThan(1000);
});
