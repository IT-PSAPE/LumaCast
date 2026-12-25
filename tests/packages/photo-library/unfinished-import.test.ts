import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { at, fakeEngine, Library, move } from "./support";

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
  await move(library.file("Gala"), library.file("drawer/Gala"));
  await library.start();
  library.commands.importer.resume();
  await library.commands.importer.idle();
  const { id } = library.state.imports[0]!;
  expect(library.state.imports[0]).toMatchObject({ running: false, total: 30 });
  await expect(library.run("continue_import", { id })).rejects.toThrow("SOURCE_AWAY");
  await move(library.file("drawer/Gala"), library.file("Gala"));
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
  await move(folder, library.file("away"));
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
    await move(library.file(folder), library.file(`${folder}-old`));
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

it.each([[5 * HOUR, ["Gala"]], [WEEK, ["Gala", "two"]]])("adds a folder inside the one a shoot came from only when taken close to it", async (later, expected) => {
  const library = await Library.create();
  await photos(library, "Gala/one", 1, 2);
  await library.run("import_photos", { paths: [library.file("Gala")] });
  await library.reopen();
  await library.shot("Gala/two/1.jpg", { taken: at(later) });
  await library.run("import_photos", { paths: [library.file("Gala/two")] });
  expect(shoots(library)).toEqual(expected);
});

it.each(["Gala", "20261225"])("adds to the folder a shoot came from however late: %s", async (name) => {
  const library = await Library.create();
  const folder = await photos(library, name, 1, 2);
  await library.run("import_photos", { paths: [folder] });
  await library.shot(`${name}/late.jpg`, { taken: at(WEEK) });
  expect(await library.run("import_photos", { paths: [folder] })).toMatchObject({ joined: name });
});

/** An import of a card, into a shoot if one is given, that stopped because the card was pulled; the app is closed. */
async function pulledCard(into?: string) {
  const { library, stopAfter, go } = await gated();
  let shootId: string | undefined;
  if (into) shootId = (await library.run("import_photos", { paths: [await photos(library, into, 901, 901)] })).shootId!;
  const card = await photos(library, "NIKON/DCIM", 1, 30);
  const before = library.state.photos.length;
  stopAfter(20);
  const work = library.run("import_photos", { paths: [card], ...(shootId ? { shootId } : { name: "Gala" }) });
  await vi.waitFor(() => expect(library.state.photos.length).toBeGreaterThan(before));
  await move(card, library.file("NIKON/old"));
  go();
  expect(await work).toMatchObject({ unfinished: true });
  await library.commands.close();
  return library;
}
async function resumed(library: Library) {
  await library.start();
  library.commands.importer.resume();
  await library.commands.importer.idle();
  expect(library.state.imports).toEqual([]);
  return library.state.shoots.map(({ id, name }) => [name, library.state.photos.filter((photo) => photo.shootId === id).length]);
}

it("goes on with a card that was pulled, into its shoot", async () => {
  const library = await pulledCard();
  await move(library.file("NIKON/old"), library.file("NIKON/DCIM"));
  // Its name today does not matter.
  await library.start();
  await library.run("rename_shoot", { id: library.state.shoots[0]!.id, name: "Spring gala" });
  await library.commands.close();
  expect(await resumed(library)).toEqual([["Spring gala", 30]]);
});

it.each([["other", 501], ["the same", 1]])("makes a new shoot when the pulled card comes back with a later event under %s names", async (_names, first) => {
  const library = await pulledCard();
  for (let i = 0; i < 8; i++) await library.shot(`NIKON/DCIM/${String(first + i).padStart(3, "0")}.jpg`, { taken: at(WEEK + i), pad: 5 });
  await library.start();
  const before = library.state.photos.length;
  await library.commands.close();
  expect(await resumed(library)).toEqual([["Gala", before], ["19 May 2026", 8]]);
});

it("goes on into the shoot a person chose for a card, whatever is on it", async () => {
  const library = await pulledCard("Festival");
  await library.start();
  const before = library.state.photos.length;
  await library.commands.close();
  for (let i = 0; i < 8; i++) await library.shot(`NIKON/DCIM/${501 + i}.jpg`, { taken: at(WEEK + i) });
  expect(await resumed(library)).toEqual([["Festival", before + 8]]);
});

it("takes a new photo at the place of a removed one for a new one", async () => {
  const library = await pulledCard();
  await library.start();
  await library.run("remove_photos_from_library", { ids: [library.named("001.jpg").id] });
  await library.commands.close();
  await library.shot("NIKON/DCIM/001.jpg", { taken: at(WEEK), pad: 5 });
  await resumed(library);
  expect(library.named("001.jpg").capturedAt).toBe(at(WEEK));
});

/** Two imports, the first of which has photos in and waits for the gate. */
async function twoImports() {
  const { library, stopAfter, go } = await gated();
  const first = await photos(library, "A", 1, 30), second = await photos(library, "B", 101, 110);
  stopAfter(12);
  const one = library.run("import_photos", { paths: [first] });
  await vi.waitFor(() => expect(library.state.photos.length).toBeGreaterThan(0));
  return { library, go, first, second, one };
}

it("reads one import at a time, also when one of them could not be noted", async () => {
  const { library, go, first, one } = await twoImports();
  vi.spyOn(library.commands.service, "noteImport").mockRejectedValueOnce(new Error("ENOSPC"));
  const failed = expect(library.run("import_photos", { paths: [first] })).rejects.toThrow("ENOSPC");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const three = library.run("import_photos", { paths: [first] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  go();
  await Promise.all([one, failed, three]);
  expect(names(library)).toHaveLength(30);
  expect(shoots(library)).toEqual(["A"]);
});

it("takes back the import that runs, not the one behind it", async () => {
  const { library, go, second, one } = await twoImports();
  const two = library.run("import_photos", { paths: [second] });
  // Neither this nor a removal waits for the files the engine is at, and those do not come in afterwards.
  expect((await library.run("undo"))?.label).toBe("Import");
  go();
  expect(shoots(library)).not.toContain("A");
  expect(await one).toMatchObject({ cancelled: true });
  await two;
  expect(shoots(library)).toEqual(["B"]);
  expect(names(library)).toHaveLength(10);
});

it.each(["undo", "remove_shoot"] as const)("starts the next import only when what stopped the one before is done: %s", async (command) => {
  const { library, go, first, one } = await twoImports();
  await cp(first, library.file("copy"), { recursive: true, preserveTimestamps: true });
  const two = library.run("import_photos", { paths: [library.file("copy")] });
  const { service } = library.commands, method = command === "undo" ? "step" : "removeShoot", real = service[method].bind(service) as (...args: unknown[]) => Promise<never>;
  vi.spyOn(service, method).mockImplementation(async (...args: unknown[]) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return real(...args);
  });
  const done = library.run(command as "remove_shoot", (command === "undo" ? {} : { id: library.state.shoots[0]!.id }) as { id: string });
  go();
  await Promise.all([one, two, done]);
  expect(shoots(library)).toEqual(["copy"]);
  expect(names(library)).toHaveLength(30);
});

it("stops the imports into a shoot that is removed, and only those", async () => {
  const { library, go, first, second, one } = await twoImports();
  const { id } = library.state.shoots[0]!;
  const more = library.run("import_photos", { paths: [first], shootId: id }), two = library.run("import_photos", { paths: [second] });
  await library.run("remove_shoot", { id });
  go();
  expect(shoots(library)).not.toContain("A");
  expect([(await one).cancelled, (await more).cancelled, (await two).cancelled]).toEqual([true, true, undefined]);
  await resumed((await library.commands.close(), library));
  expect(shoots(library)).toEqual(["B"]);
  expect(names(library)).toHaveLength(10);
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

it("notices without being told when another drive goes and comes, and does not hold on to it", async () => {
  // No system drive to be found makes every folder one on another drive.
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, "/nowhere at all");
  try {
    const library = await Library.create();
    await mkdir(library.file("drive"));
    await library.run("import_photos", { paths: [await photos(library, "drive/Gala", 1, 5)] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Windows refuses this while a folder inside is watched, as it refuses to eject the drive.
    expect(library.commands.originals["watchers"].size).toBe(0);
    const missing = (count: number) => vi.waitFor(() => expect(library.state.photos.filter((photo) => photo.missing)).toHaveLength(count), 2000);
    for (let i = 0; i < 2; i++) {
      await move(library.file("drive"), library.file("unplugged"));
      await missing(5);
      await move(library.file("unplugged"), library.file("drive"));
      await missing(0);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("looks for a shoot on the system's drive until it is back", async () => {
  const library = await Library.create();
  const folder = await photos(library, "Gala", 1, 5);
  await library.run("import_photos", { paths: [folder] });
  await move(folder, library.file("away"));
  await library.commands.originals.check();
  expect(library.state.photos.every((photo) => photo.missing)).toBe(true);
  await move(library.file("away"), folder);
  await vi.waitFor(() => expect(library.state.photos.some((photo) => photo.missing)).toBe(false), 2000);
});

it.each(["restore", "undo", "redo"] as const)("does not double photos that come back while their folder is imported again: %s", async (how) => {
  const { library, stopAfter, go } = await gated();
  const folder = await photos(library, "Gala", 1, 40);
  await library.run("import_photos", { paths: [folder] });
  const ids = library.state.photos.map((photo) => photo.id);
  if (how === "redo") await library.run("undo");
  else await library.run("remove_shoot", { id: library.state.shoots[0]!.id });
  stopAfter(how === "restore" ? 20 : 0);
  const work = library.run("import_photos", { paths: [folder] });
  if (how === "restore") {
    await vi.waitFor(() => expect(library.state.photos.length).toBeGreaterThan(0));
    await library.run("restore_photos_to_library", { ids });
  } else {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await library.run(how);
  }
  go();
  const { imported, already } = await work;
  expect(names(library)).toHaveLength(40);
  expect(new Set(names(library)).size).toBe(40);
  expect(new Set([...imported, ...already]).size).toBe(40);
  expect(library.state.photos.every((photo) => library.state.shoots.some((shoot) => shoot.id === photo.shootId))).toBe(true);
});
