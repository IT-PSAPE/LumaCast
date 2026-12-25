import { cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { at, fakeEngine, Library } from "./support";

/** A library whose engine reads files only while the gate is open. */
async function gated() {
  const real = fakeEngine();
  let left = Infinity, open = () => {}, gate = Promise.resolve();
  const library = await Library.create({
    inspect: async (file) => {
      if (left-- <= 0) await gate;
      return real.inspect(file);
    },
  });
  return {
    library,
    stopAfter: (count: number) => { left = count; gate = new Promise((resolve) => (open = resolve)); },
    go: () => { left = Infinity; open(); },
  };
}
const names = (library: Library) => library.state.photos.map((photo) => photo.name);
const shoots = (library: Library) => library.state.shoots.map((shoot) => shoot.name);
async function photos(library: Library, folder: string, from: number, to: number) {
  for (let i = from; i <= to; i++) await library.shot(`${folder}/${String(i).padStart(3, "0")}.jpg`, { taken: at(i) });
  return library.file(folder);
}
const over = (library: Library) => vi.waitFor(() => expect(library.state.imports).toEqual([]), 3000);

/** Imports 30 photos and quits when some are in. */
async function cutShort() {
  const { library, stopAfter, go } = await gated();
  const folder = await photos(library, "Gala", 1, 30);
  stopAfter(20);
  const work = library.run("import_photos", { paths: [folder] });
  await new Promise((resolve) => setTimeout(resolve, 300));
  // Does not wait for the files the engine is at.
  await library.commands.close();
  go();
  await work;
  return library;
}

it("goes on with an import after a restart, into the same shoot", async () => {
  const library = await cutShort();
  await library.start();
  const [stopped] = library.state.imports;
  expect(stopped).toMatchObject({ folder: library.file("Gala"), total: 30, running: false, shootId: library.state.shoots[0]!.id });
  expect(stopped!.done).toBe(library.state.photos.length);
  expect(stopped!.done).toBeLessThan(30);
  // One taken out by hand meanwhile stays out.
  await library.run("remove_photos_from_library", { ids: [library.named("001.jpg").id] });
  library.commands.importer.resume();
  expect(library.state.imports[0]).toMatchObject({ running: true, done: stopped!.done });
  await over(library);
  expect(names(library)).toHaveLength(29);
  expect(shoots(library)).toEqual(["Gala"]);
  // Undo takes back what came now, not what was there.
  await library.run("undo");
  expect(names(library)).toHaveLength(stopped!.done - 1);
});

it("goes on after a crash, from what the journal holds", async () => {
  const { library, stopAfter, go } = await gated();
  const folder = await photos(library, "Gala", 1, 30);
  await library.commands.service.checkpoint();
  stopAfter(20);
  const work = library.run("import_photos", { paths: [folder] });
  await vi.waitFor(() => expect(library.state.photos.length).toBeGreaterThan(0));
  await library.commands.service.idle();
  // The files as they are at this moment, opened by another run of the app.
  const crashed = await Library.create({}, async (directory) => {
    for (const file of ["catalog.json", "catalog.json.journal"]) await cp(library.file(file), `${directory}/${file}`);
  });
  go();
  await work;
  expect(crashed.state.imports).toMatchObject([{ total: 30, running: false, shootId: crashed.state.shoots[0]!.id }]);
  crashed.commands.importer.resume();
  await over(crashed);
  expect(names(crashed)).toHaveLength(30);
  expect(shoots(crashed)).toEqual(["Gala"]);
});

it("opens a catalog whose list of imports is damaged", async () => {
  const library = await cutShort();
  const file = library.file("catalog.json"), catalog = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...catalog, imports: [{ id: 1 }] }));
  await library.start();
  expect(library.state).toMatchObject({ imports: [], shoots: [{ name: "Gala" }] });
  expect(names(library)).toHaveLength(catalog.photos.length);
});

it("keeps an import whose source is away until it is continued or given up", async () => {
  const library = await cutShort();
  await mkdir(library.file("drawer"));
  await rename(library.file("Gala"), library.file("drawer/Gala"));
  await library.start();
  library.commands.importer.resume();
  await library.commands.importer.idle();
  const { id } = library.state.imports[0]!;
  expect(library.state.imports[0]).toMatchObject({ running: false, total: 30 });
  await expect(library.run("continue_import", { id })).rejects.toThrow("SOURCE_AWAY");
  await rename(library.file("drawer/Gala"), library.file("Gala"));
  const result = await library.run("continue_import", { id });
  expect(result.shootId).toBe(library.state.shoots[0]!.id);
  expect(names(library)).toHaveLength(30);
  expect(library.state.imports).toEqual([]);
  await expect(library.run("continue_import", { id })).rejects.toThrow("NOT_FOUND");
});

it("stops when the source goes away on the way, and can be given up", async () => {
  const { library, stopAfter, go } = await gated();
  const folder = await photos(library, "Gala", 1, 30);
  stopAfter(20);
  const work = library.run("import_photos", { paths: [folder] });
  await vi.waitFor(() => expect(library.state.photos.length).toBeGreaterThan(0));
  await rename(folder, library.file("away"));
  go();
  const result = await work;
  expect(result).toMatchObject({ unfinished: true, errors: [] });
  const [stopped] = library.state.imports;
  expect(stopped).toMatchObject({ done: result.imported.length, total: 30, running: false });
  await library.run("forget_import", { id: stopped!.id });
  await library.reopen();
  expect(library.state.imports).toEqual([]);
  expect(names(library)).toHaveLength(result.imported.length);
});

it("does not come back to an import the person stopped, or took back while it ran", async () => {
  const { library, stopAfter, go } = await gated();
  const folder = await photos(library, "Gala", 1, 30);
  for (const command of ["cancel_import", "undo"] as const) {
    stopAfter(12);
    const work = library.run("import_photos", { paths: [folder] });
    await vi.waitFor(() => expect(library.state.photos.length).toBeGreaterThan(0));
    const stop = library.run(command);
    await new Promise((resolve) => setTimeout(resolve, 20));
    go();
    await Promise.all([work, stop]);
    expect(library.state.imports).toEqual([]);
    if (command === "cancel_import") await library.run("undo");
    expect(library.state).toMatchObject({ photos: [], shoots: [] });
  }
});

it("adds new photos of a folder to the shoot its other photos are in", async () => {
  const library = await Library.create();
  const folder = await photos(library, "Gala", 1, 3);
  await library.run("import_photos", { paths: [folder] });
  await library.run("rename_shoot", { id: library.state.shoots[0]!.id, name: "Spring gala" });
  await photos(library, "Gala/card 2", 4, 6);
  const { shootId, imported } = await library.run("import_photos", { paths: [folder] });
  expect([shootId, imported.length]).toEqual([library.state.shoots[0]!.id, 3]);
  expect(shoots(library)).toEqual(["Spring gala"]);
  await library.run("undo");
  expect(names(library)).toEqual(["001.jpg", "002.jpg", "003.jpg"]);
  await library.run("redo");
  // A name asks for a shoot of its own.
  await photos(library, "Gala/card 3", 7, 8);
  await library.run("import_photos", { paths: [folder], name: "Evening" });
  expect(shoots(library)).toEqual(["Spring gala", "Evening"]);
});

it("knows the folder a shoot came from when its photos have left it, but not a card's", async () => {
  const library = await Library.create();
  for (const [folder, first] of [["Gala", 1], ["DCIM", 21]] as const) {
    await photos(library, folder, first, first + 2);
    await library.run("import_photos", { paths: [library.file(folder)], name: folder });
    await rename(library.file(folder), library.file(`${folder}-old`));
    await photos(library, folder, first + 10, first + 11);
    await library.run("import_photos", { paths: [library.file(folder)] });
  }
  expect(shoots(library)).toEqual(["Gala", "DCIM", "12 May 2026"]);
});

const HOUR = 3600, WEEK = 7 * 24 * HOUR;
/** A card with photos of one evening, then with more on it. */
async function cardTwice(later: number) {
  const library = await Library.create();
  const card = await photos(library, "card/DCIM", 1, 3);
  await library.run("import_photos", { paths: [card], name: "Gala" });
  for (const i of [1, 2]) await library.shot(`card/DCIM/new${i}.jpg`, { taken: at(later + i) });
  return { library, result: await library.run("import_photos", { paths: [card] }) };
}

it.each([5 * HOUR, 12 * HOUR])("adds a card read twice on one evening to one shoot", async (later) => {
  const { library, result } = await cardTwice(later);
  expect(result).toMatchObject({ joined: "Gala", shootId: library.state.shoots[0]!.id });
  expect(result.imported).toHaveLength(2);
  expect(shoots(library)).toEqual(["Gala"]);
});

it("makes a new shoot of what a card holds from a week later", async () => {
  const { library, result } = await cardTwice(WEEK);
  expect(result.joined).toBeUndefined();
  expect(shoots(library)).toEqual(["Gala", "19 May 2026"]);
  expect(library.state.photos.filter((photo) => photo.shootId === result.shootId)).toHaveLength(2);
});

it("makes a new shoot of what was taken more than 12 hours later", async () => {
  const { library } = await cardTwice(12 * HOUR + 5);
  expect(shoots(library)).toHaveLength(2);
});

it("makes a new shoot of a folder that holds several events", async () => {
  const library = await Library.create();
  await library.run("import_photos", { paths: [await photos(library, "events/Gala", 1, 3)] });
  await library.shot("events/Gala/late.jpg", { taken: at(30) });
  await library.shot("events/Fair/1.jpg", { taken: at(WEEK) });
  const result = await library.run("import_photos", { paths: [library.file("events")] });
  expect(result.joined).toBeUndefined();
  expect(result.imported).toHaveLength(2);
  expect(shoots(library)).toEqual(["Gala", "events"]);
});

it("adds a folder inside the one a shoot came from, however late", async () => {
  const library = await Library.create();
  await photos(library, "Gala/one", 1, 2);
  await library.run("import_photos", { paths: [library.file("Gala")] });
  await library.reopen();
  await library.shot("Gala/two/DCIM/1.jpg", { taken: at(WEEK) });
  expect(await library.run("import_photos", { paths: [library.file("Gala/two")] })).toMatchObject({ joined: "Gala" });
});

it("reads again after a quit what it could not place yet", async () => {
  const { library, stopAfter, go } = await gated();
  const card = await photos(library, "card/DCIM", 1, 3);
  await library.run("import_photos", { paths: [card], name: "Gala" });
  for (let i = 1; i <= 20; i++) await library.shot(`card/DCIM/new${i}.jpg`, { taken: at(i === 20 ? WEEK : 60 + i) });
  stopAfter(8);
  const work = library.run("import_photos", { paths: [card] });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await library.commands.close();
  go();
  await work;
  await library.start();
  expect(names(library)).toHaveLength(3);
  expect(library.state.imports).toMatchObject([{ total: 23, shootId: null }]);
  library.commands.importer.resume();
  await over(library);
  expect(names(library)).toHaveLength(23);
  expect(shoots(library)).toHaveLength(2);
});

it("looks for a shoot that is away until it is back", async () => {
  const library = await Library.create();
  await mkdir(library.file("drive"));
  const folder = await photos(library, "drive/Gala", 1, 5);
  await library.run("import_photos", { paths: [folder] });
  // Nothing is told about a folder above the watched one.
  await rename(library.file("drive"), library.file("unplugged"));
  await library.commands.originals.check();
  expect(library.state.photos.every((photo) => photo.missing)).toBe(true);
  await rename(library.file("unplugged"), library.file("drive"));
  await vi.waitFor(() => expect(library.state.photos.some((photo) => photo.missing)).toBe(false), 2000);
});
