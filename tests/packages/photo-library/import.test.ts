import { mkdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { at, fakeEngine, gate, Library, measures, move } from "./support";

const names = (library: Library) => library.state.photos.map((photo) => photo.name);

it("imports a folder as a shoot, in the order the photos were taken", async () => {
  const library = await Library.create();
  await library.shot("Gala/b/IMG_2.jpg", { taken: at(5) });
  await library.shot("Gala/IMG_10.jpg", { taken: at(9) });
  await library.shot("Gala/IMG_3.jpg", { taken: at(1) });
  await library.shot("Gala/IMG_3.cr3", { taken: at(1) });
  await library.shot("Gala/._IMG_3.jpg");
  await library.shot("Gala/notes.txt");
  const result = await library.run("import_photos", { paths: [library.file("Gala")] });
  expect(result).toMatchObject({ errors: [], already: [], found: [], shootId: library.state.shoots[0]!.id });
  expect(library.state.shoots.map((shoot) => shoot.name)).toEqual(["Gala"]);
  expect(names(library)).toEqual(["IMG_3.cr3", "IMG_3.jpg", "IMG_2.jpg", "IMG_10.jpg"]);
  // A RAW file starts with the sharpening the camera gives its own JPEGs.
  expect(library.named("IMG_3.cr3").recipe.sharpening).toBeGreaterThan(0);
  expect(library.named("IMG_3.jpg").recipe.sharpening).toBe(0);
});

it("names a shoot of loose files after their day and reports what it cannot read", async () => {
  const library = await Library.create();
  const good = await library.shot("one.jpg", { taken: at(1) });
  await writeFile(library.file("broken.jpg"), "not a photo");
  const notes = await library.shot("notes.txt");
  const result = await library.run("import_photos", { paths: [good, good, library.file("broken.jpg"), notes] });
  expect(result.imported).toHaveLength(1);
  expect(result.errors.map((error) => error.path).sort()).toEqual([library.file("broken.jpg"), notes]);
  expect(library.state.shoots[0]!.name).toBe("12 May 2026");
});

it("finds each photo of a folder once, however it is chosen", async () => {
  const library = await Library.create();
  for (const name of ["Gala/1.jpg", "Gala/part/2.jpg", "Gala/.hidden/3.jpg", "Gala/._1.jpg", "Gala/notes.txt", "Gala/part.jpg/4.jpg"]) await library.shot(name, { taken: at(name.length) });
  await symlink(library.file("Gala"), library.file("link"), "junction");
  await symlink(library.file("Gala/part"), library.file("Gala/again"), "junction");
  const { imported, errors } = await library.run("import_photos", { paths: ["Gala/part", "link", "Gala", "Gala/part/2.jpg"].map((name) => library.file(name)) });
  expect([imported.length, errors]).toEqual([3, []]);
  expect(library.state.photos.map((photo) => photo.path).sort()).toEqual(["Gala/1.jpg", "Gala/part.jpg/4.jpg", "Gala/part/2.jpg"].map((name) => library.file(name)).sort());
});

it("knows a photo it has, wherever the copy is", async () => {
  const library = await Library.create();
  await library.shot("card/IMG_1.jpg", { taken: at(1) });
  await library.shot("backup/IMG_1.jpg", { taken: at(1) });
  const first = await library.run("import_photos", { paths: [library.file("card")] });
  const again = await library.run("import_photos", { paths: [library.file("card"), library.file("backup")] });
  expect(again).toMatchObject({ imported: [], already: [first.imported[0], first.imported[0]], shootId: first.shootId });
  expect(library.state.shoots).toHaveLength(1);
});

it("treats a used memory card as new photos under old names", async () => {
  const library = await Library.create();
  const file = await library.shot("card/IMG_1.jpg", { taken: at(1) });
  await library.run("import_photos", { paths: [file] });
  await library.edit("IMG_1.jpg", { exposure: 2 });
  await library.shot("card/IMG_1.jpg", { taken: at(5000) });
  const result = await library.run("import_photos", { paths: [file] });
  expect(result.imported).toHaveLength(1);
  expect(library.commands.service.photo(result.imported[0]!).recipe.exposure).toBe(0);
  // Noticed by the import itself.
  const old = library.state.photos.find((photo) => photo.id !== result.imported[0])!;
  expect(old).toMatchObject({ missing: true, recipe: { exposure: 2 } });
});

it("finds a moved photo again with its edits, unless two could be it", async () => {
  const library = await Library.create();
  await library.shot("a/IMG_1.jpg", { taken: at(1) });
  // Two that no rule can tell apart once their folder is gone.
  await library.shot("a/x/IMG_2.jpg", { taken: at(2) });
  await library.run("import_photos", { paths: [library.file("a")] });
  const [twin] = library.state.photos.filter((photo) => photo.name === "IMG_2.jpg");
  // An import would not add it twice; an old catalog may have it.
  await library.commands.service["mutate"]({}, (draft) => draft.add({ ...twin!, id: "twin", path: library.file("a/y/IMG_2.jpg"), folder: library.file("a/y") }));
  await library.edit("IMG_1.jpg", { exposure: 1 });
  await mkdir(library.file("b"));
  await move(library.file("a/IMG_1.jpg"), library.file("b/IMG_1.jpg"));
  await move(library.file("a/x/IMG_2.jpg"), library.file("b/IMG_2.jpg"));
  await library.commands.originals.check();
  expect(library.state.photos.every((photo) => photo.missing)).toBe(true);
  const { found, imported } = await library.run("import_photos", { paths: [library.file("b")] });
  expect([found.length, imported.length]).toEqual([1, 1]);
  const photo = library.named("IMG_1.jpg");
  expect(photo).toMatchObject({ path: library.file("b/IMG_1.jpg"), recipe: { exposure: 1 } });
  expect(photo.missing).toBeUndefined();
});

it("leaves out a deleted original at once and takes it back with its edits", async () => {
  const library = await Library.create();
  const file = await library.shot("a/IMG_1.jpg", { taken: at(1) });
  await library.shot("a/IMG_2.jpg", { taken: at(2) });
  await library.run("import_photos", { paths: [library.file("a")] });
  await library.edit("IMG_1.jpg", { exposure: 1 });
  await unlink(file);
  await vi.waitFor(() => expect(library.named("IMG_1.jpg").missing).toBe(true), 20_000);
  await library.reopen();
  expect(library.named("IMG_1.jpg").missing).toBe(true);
  await library.shot("a/IMG_1.jpg", { taken: at(1) });
  await library.commands.originals.check();
  expect(library.named("IMG_1.jpg").recipe.exposure).toBe(1);
  expect(library.named("IMG_1.jpg").missing).toBeUndefined();
  // Saved again by another program: still the same photo.
  await library.shot("a/IMG_1.jpg", { taken: at(1), pad: 9 });
  await library.commands.originals.check();
  expect(library.named("IMG_1.jpg").missing).toBeUndefined();
  await rm(library.file("a"), { recursive: true });
  await library.commands.originals.check();
  expect(library.state.photos.every((photo) => photo.missing)).toBe(true);
});

it("counts a file saved elsewhere as one more change, however many came in between", async () => {
  const real = fakeEngine();
  let release = () => {};
  let gate: Promise<void> | undefined;
  const library = await Library.create({ inspect: async (file) => { await gate; return real.inspect(file); } });
  const file = await library.shot("a/1.jpg", { taken: at(1) });
  await library.run("import_photos", { paths: [file] });
  gate = new Promise((resolve) => (release = resolve));
  await library.shot("a/1.jpg", { taken: at(1), pad: 5 });
  const check = library.commands.originals.check();
  await library.edit("1.jpg", { exposure: 1 });
  await library.edit("1.jpg", { exposure: 2 });
  release();
  await check;
  expect(library.named("1.jpg").revision).toBe(3);
});

it("leaves a photo without measures when they come out wrong", async () => {
  const library = await Library.create({ measure: async () => measures({ sharpness: NaN }) });
  await library.run("import_photos", { paths: [await library.shot("a/1.jpg", { taken: at(1) })] });
  await expect(library.commands.measurer.get(library.named("1.jpg"))).rejects.toThrow("could not be measured");
  expect(library.named("1.jpg").measures).toBeUndefined();
});

it("shows photos while the rest are read, and keeps them when cancelled", async () => {
  const real = fakeEngine();
  const { open, opened } = gate();
  let reads = 0;
  const library = await Library.create({
    inspect: async (file) => {
      if (++reads > 20) await opened;
      return real.inspect(file);
    },
  });
  for (let i = 0; i < 80; i++) await library.shot(`Fair/${i}.jpg`, { taken: at(i) });
  const work = library.run("import_photos", { paths: [library.file("Fair")] });
  await library.photosOver(0);
  expect((await library.run("import_progress"))!.total).toBe(80);
  await library.edit(library.state.photos[0]!.name, { exposure: 1 });
  await library.run("cancel_import");
  const result = await work;
  expect(result.imported.length).toBe(library.state.photos.length);
  expect(reads).toBeLessThan(80);
  expect(await library.run("import_progress")).toBeNull();
  // Only now: it did not wait for the files it was at.
  open();
});
