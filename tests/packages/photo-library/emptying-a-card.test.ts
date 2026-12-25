import { mkdir, readFile, readdir, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cardNote } from "../../../apps/flux/renderer/state/card";
import type { ImportResult } from "../../../packages/photo-library/src/import-reading";
import { separate } from "./separate-drives";
import { at, fakeEngine, Library, move } from "./support";

// "The card can be emptied" makes someone wipe it. Each of these once said so with photos that were only on the card.

const broken = vi.hoisted(() => ({ folder: "", link: "", next: null as null | (() => Promise<void>) }));
vi.mock("../../../packages/photo-library/src/drives", async (original) => (await import("./separate-drives")).withDrives(await original()));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const read = async (folder: string, ...rest: []) => {
    if (broken.folder && String(folder).endsWith(broken.folder)) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    const { next } = broken;
    // Once the card was looked at, while its files are listed.
    if (next && rest.length) {
      broken.next = null;
      await next();
    }
    return real.readdir(folder, ...rest);
  };
  const link: typeof real.link = async (...given) => {
    if (broken.link) throw Object.assign(new Error(broken.link), { code: broken.link });
    return real.link(...given);
  };
  return { ...real, readdir: read, link, default: { ...real, readdir: read, link } };
});
beforeEach(() => {
  Object.assign(broken, { folder: "", link: "", next: null });
  separate.on = true;
});
afterEach(() => void vi.restoreAllMocks());

const DAY = "12 May 2026";
const canBeEmptied = (result: ImportResult) => cardNote(result)?.safe === true;
const bring = (library: Library, ...folders: string[]) => library.run("import_photos", { paths: (folders.length ? folders : ["card"]).map((folder) => library.file(folder)) });
async function withCard(count = 3, over: Parameters<typeof Library.create>[0] = {}) {
  const library = await Library.create(over);
  for (let i = 1; i <= count; i++) await library.shot(`card/DCIM/100CANON/IMG_${i}.jpg`, { taken: at(i), pad: i });
  return library;
}
const onCard = (library: Library) => library.state.photos.filter((photo) => photo.path.startsWith(library.file("card")));

it("says so when all is on the disk", async () => {
  const library = await withCard();
  expect(canBeEmptied(await bring(library))).toBe(true);
  expect(canBeEmptied(await bring(library))).toBe(true);
});

it("does not with a folder that cannot be read, in or beside the chosen one", async () => {
  const library = await withCard();
  await library.shot("card/DCIM/101CANON/IMG_9.jpg", { taken: at(9) });
  await library.shot("card/PRIVATE/M4ROOT/CLIP/C0001.MP4");
  broken.folder = "101CANON";
  expect(canBeEmptied(await bring(library))).toBe(false);
  broken.folder = "CLIP";
  const result = await bring(library, "card/DCIM");
  expect(result).toMatchObject({ notCopied: 0, errors: [] });
  expect(result.otherFiles).toBeUndefined();
});

it("copies photos that the library has in a folder of the card itself", async () => {
  const library = await withCard();
  await library.shot("card/Selects/S_1.jpg", { taken: at(50) });
  await bring(library, "card/Selects");
  expect(onCard(library)).toHaveLength(1);
  const result = await bring(library);
  expect(onCard(library)).toEqual([]);
  expect(result).toMatchObject({ copied: 4, notCopied: 0, otherFiles: 0 });
});

it("copies a folder of the card that is chosen together with the camera's, each picture once", async () => {
  const library = await withCard();
  for (const name of ["IMG_1.jpg", "IMG_2.jpg"]) {
    const from = library.file("card/DCIM/100CANON", name), to = library.file("card/Selects", name), { atime, mtime } = await stat(from);
    await mkdir(path.dirname(to), { recursive: true });
    await writeFile(to, await readFile(from));
    await utimes(to, atime, mtime);
  }
  await library.shot("card/Selects/S_1.jpg", { taken: at(50) });
  const result = await bring(library, "card/DCIM", "card/Selects");
  expect(onCard(library)).toEqual([]);
  expect(library.state.photos).toHaveLength(4);
  expect(await readdir(library.file("copies", DAY))).toHaveLength(4);
  expect(canBeEmptied(result)).toBe(true);
});

it("refuses to copy to the card itself, and leaves nothing there", async () => {
  const library = await withCard();
  await library.run("set_copy_folder", { directory: library.file("card/Photos") });
  await rm(library.file("card/Photos"), { recursive: true });
  await expect(bring(library)).rejects.toThrow("COPY_FOLDER_ON_CARD");
  expect((await readdir(library.file("card"))).sort()).toEqual(["DCIM"]);
  await library.run("set_copy_folder", { directory: library.file("copies") });
  expect(await library.run("continue_import", { id: library.state.imports[0]!.id })).toMatchObject({ copied: 3, notCopied: 0, otherFiles: 0 });
});

it("makes a copy again that was cut short, and keeps the edits", async () => {
  const library = await withCard();
  await bring(library);
  await library.edit("IMG_2.jpg", { exposure: 1 });
  const { id, path: cut } = library.named("IMG_2.jpg");
  await truncate(cut, 10);
  const result = await bring(library);
  expect(result).toMatchObject({ copied: 1, notCopied: 0, imported: [] });
  expect(library.state.photos).toHaveLength(3);
  const photo = library.state.photos.find((one) => one.id === id)!;
  expect(photo.recipe.exposure).toBe(1);
  expect(await readFile(photo.path, "utf8")).toBe(await readFile(library.file("card/DCIM/100CANON/IMG_2.jpg"), "utf8"));
});

it.each(["the same shoot", "another shoot"])("brings another camera's photo of the same name, size and time into %s", async (shoot) => {
  const library = await withCard(1), name = shoot === "another shoot" ? "Second camera" : undefined;
  const first = library.file("card/DCIM/100CANON/IMG_1.jpg"), other = library.file("card2/DCIM/100CANON/IMG_1.jpg");
  const { atime, mtime } = await stat(first), text = await readFile(first, "utf8");
  await mkdir(path.dirname(other), { recursive: true });
  await writeFile(other, `${text.slice(0, -1)}\n`);
  await utimes(other, atime, mtime);
  await bring(library);
  for (const copied of [1, 0]) {
    const result = await library.run("import_photos", { paths: [library.file("card2")], ...(name && { name }) });
    expect(result).toMatchObject({ copied, imported: copied ? [expect.any(String)] : [] });
    expect(canBeEmptied(result)).toBe(true);
    expect(library.state.photos).toHaveLength(2);
  }
});

it("does not when a program has changed the file on the disk since", async () => {
  const library = await withCard();
  await bring(library);
  const { path: file } = library.named("IMG_2.jpg"), { atime, mtime } = await stat(file);
  await writeFile(file, "another picture");
  // Some keep the time.
  await utimes(file, atime, mtime);
  expect(await bring(library)).toMatchObject({ copied: 0, notCopied: 1, imported: [] });
  expect(library.state.photos).toHaveLength(3);
});

it("does not when the card is pulled right after the last copy", async () => {
  const library = await withCard();
  await library.shot("card/DCIM/100CANON/MVI_9.mp4");
  const { service } = library.commands, add = service.add.bind(service);
  vi.spyOn(service, "add").mockImplementation(async (...given) => {
    const ids = await add(...given);
    if (library.state.photos.length === 3) await move(library.file("card/DCIM"), library.file("pulled"));
    return ids;
  });
  const result = await bring(library);
  expect(library.state.photos).toHaveLength(3);
  expect(result.otherFiles).toBeUndefined();
});

it("counts every file that is not known to be a camera's or a system's own", async () => {
  const library = await withCard();
  const own = [
    "DCIM/CANONMSC/M0100.CTG", "MISC/AUTPRINT.MRK", "NIKON001.DSC", "DCIM/NC_FLLST.DAT", "PRIVATE/SONY/SONYCARD.IND", "PRIVATE/M4ROOT/THMBNL/C0001T01.JPG",
    "AVF_INFO/AVIN0001.BNP", "PRIVATE/AVCHD/BDMV/INDEX.BDM", "System Volume Information/WPSettings.dat", ".Trashes/501/IMG_7.jpg", "._DCIM", ".DS_Store", "DCIM/100CANON/Thumbs.db",
  ];
  for (const name of own) await library.shot(`card/${name}`);
  expect(await bring(library, "card/DCIM")).toMatchObject({ notCopied: 0, otherFiles: 0 });
  const wanted = ["IMG_4.JXL", "IMG_4.MPO", "IMG_4.INSV", "IMG_4.MPG", "IMG_4.LRV", "IMG_4.xmp", "IMG_4.WAV", "GPS.LOG", "DJI_0001_Timestamp.MRK", "without extension", ".hidden.MP4"];
  for (const name of wanted) await library.shot(`card/DCIM/100CANON/${name}`);
  expect(await bring(library, "card/DCIM")).toMatchObject({ notCopied: 0, otherFiles: wanted.length });
});

it("takes no camera's thumbnails for photos when the whole card is chosen", async () => {
  const library = await withCard();
  for (const name of ["PRIVATE/M4ROOT/THMBNL/C0001T01.JPG", "MISC/THM/100/DJI_0001.JPG", "$RECYCLE.BIN/IMG_7.jpg"]) await library.shot(`card/${name}`);
  expect(await bring(library)).toMatchObject({ copied: 3, notCopied: 0, otherFiles: 0, errors: [] });
  expect(library.state.photos).toHaveLength(3);
});

it("counts a voice memo that was added after its photo was copied", async () => {
  const library = await withCard();
  await library.shot("card/DCIM/100CANON/IMG_1.WAV");
  expect(await bring(library)).toMatchObject({ otherFiles: 0 });
  await library.shot("card/DCIM/100CANON/IMG_2.WAV");
  expect(await bring(library)).toMatchObject({ copied: 0, otherFiles: 1 });
});

it("copies from a card that was away when it was asked for", async () => {
  let go = () => {};
  const gate = new Promise<void>((resolve) => (go = resolve));
  const library = await withCard(3, { inspect: async (file) => (file.includes("Gala") && (await gate), fakeEngine().inspect(file)) });
  // The place it is mounted on stays.
  await move(library.file("card/DCIM"), library.file("pulled"));
  const before = library.commands.importer.run({ paths: [await library.shot("stick/Gala/1.jpg", { taken: at(900) })] });
  const work = bring(library);
  await vi.waitFor(() => expect(library.state.imports).toHaveLength(2));
  await move(library.file("pulled"), library.file("card/DCIM"));
  go();
  await before;
  expect(await work).toMatchObject({ copied: 3, notCopied: 0, otherFiles: 0 });
  expect(onCard(library)).toEqual([]);
});

it("waits with a card that comes back while it is read", async () => {
  const library = await withCard();
  await move(library.file("card/DCIM"), library.file("pulled"));
  broken.next = () => move(library.file("pulled"), library.file("card/DCIM"));
  expect(await bring(library)).toMatchObject({ unfinished: true, imported: [] });
  expect(await library.run("continue_import", { id: library.state.imports[0]!.id })).toMatchObject({ copied: 3, notCopied: 0, otherFiles: 0 });
});

it("says nothing about a drive that no camera has set up", async () => {
  const library = await Library.create();
  await library.shot("stick/Backup/DCIM/100CANON/IMG_1.jpg", { taken: at(1) });
  await library.shot("stick/Taxes.pdf");
  const result = await bring(library, "stick/Backup/DCIM");
  expect(result).toMatchObject({ copied: 1, notCopied: 0 });
  expect(result.otherFiles).toBeUndefined();
});

it("brings both files when one card has a damaged twin of the other's", async () => {
  const library = await withCard(1);
  const first = library.file("card/DCIM/100CANON/IMG_1.jpg"), other = library.file("card2/DCIM/100CANON/IMG_1.jpg");
  const { atime, mtime } = await stat(first), whole = " ".repeat(100_000);
  await mkdir(path.dirname(other), { recursive: true });
  for (const [file, end] of [[first, "\n"], [other, " "]] as const) {
    await writeFile(file, JSON.stringify({ taken: at(1) }) + whole + end);
    await utimes(file, atime, mtime);
  }
  expect(await bring(library, "card", "card2")).toMatchObject({ copied: 2, notCopied: 0, otherFiles: 0 });
  expect(await readdir(library.file("copies", DAY))).toHaveLength(2);
});

it("copies the same picture on two cards once", async () => {
  const library = await withCard();
  for (let i = 1; i <= 3; i++) {
    const from = library.file(`card/DCIM/100CANON/IMG_${i}.jpg`), to = library.file(`card2/DCIM/100CANON/IMG_${i}.jpg`), { atime, mtime } = await stat(from);
    await mkdir(path.dirname(to), { recursive: true });
    await writeFile(to, await readFile(from));
    await utimes(to, atime, mtime);
  }
  const result = await bring(library, "card", "card2");
  expect(library.state.photos).toHaveLength(3);
  expect(await readdir(library.file("copies", DAY))).toHaveLength(3);
  expect(canBeEmptied(result)).toBe(true);
});

it.each(["EPERM", "EISDIR"])("copies to a drive without hard links, which says %s", async (code) => {
  const library = await withCard();
  broken.link = code;
  expect(await bring(library)).toMatchObject({ copied: 3, notCopied: 0, otherFiles: 0, errors: [] });
  expect(await readdir(library.file("copies", DAY))).toHaveLength(3);
});
