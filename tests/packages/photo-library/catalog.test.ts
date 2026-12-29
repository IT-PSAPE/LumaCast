import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cropIsFilled } from "@lumacast/photo-model";
import { at, Library, measures, move } from "./support";

async function event(count = 3) {
  const library = await Library.create();
  for (let i = 1; i <= count; i++) await library.shot(`event/${i}.jpg`, { taken: at(i) });
  await library.run("import_photos", { paths: [library.file("event")] });
  return library;
}
const names = (library: Library) => library.state.photos.map((photo) => photo.name);

it("keeps edits, flags and stars across a restart", async () => {
  const library = await event();
  await library.edit("1.jpg", { exposure: 1, masks: [{ id: "m", name: "Sky", enabled: true, invert: false, adjustments: { exposure: -1 }, parts: [{ op: "add", shape: { type: "linear", from: [0, 0], to: [0, 0.5] } }] }] });
  await library.run("update_photos_metadata", { ids: [library.named("2.jpg").id], flag: "pick", rating: 4 });
  const saved = () => library.state.photos.map((photo) => ({ ...photo, measures: undefined }));
  const before = saved();
  await library.reopen();
  expect(saved()).toEqual(before);
  expect(library.state.shoots.map((shoot) => shoot.name)).toEqual(["event"]);
});

it("changes all photos of a batch or none", async () => {
  const library = await event();
  const [a, b] = library.state.photos;
  await expect(library.run("apply_batch_edits", {
    edits: [{ id: a!.id, expectedRevision: 0, patch: { exposure: 2 } }, { id: b!.id, expectedRevision: 1, patch: { exposure: 2 } }],
  })).rejects.toThrow("CONFLICT");
  expect(library.state.photos.every((photo) => photo.recipe.exposure === 0)).toBe(true);
});

it("takes changes back in order, a batch or a gesture at a time", async () => {
  const library = await event();
  const all = library.state.photos.map((photo) => ({ id: photo.id, expectedRevision: 0, patch: { contrast: 10 } }));
  await library.run("apply_batch_edits", { edits: all });
  for (const exposure of [0.2, 0.5, 0.9]) await library.edit("1.jpg", { exposure }, "drag-1");
  await library.run("update_photos_metadata", { ids: [library.named("1.jpg").id], flag: "reject" });
  expect(library.state.history).toMatchObject({ undo: "Reject", redo: null });

  await library.run("undo");
  expect(library.named("1.jpg").flag).toBeNull();
  expect((await library.run("undo"))?.label).toBe("Exposure");
  expect(library.named("1.jpg").recipe).toMatchObject({ exposure: 0, contrast: 10 });
  expect((await library.run("undo"))?.ids).toHaveLength(3);
  expect(library.state.photos.map((photo) => photo.recipe.contrast)).toEqual([0, 0, 0]);
  expect(library.state.history.undo).toBe("Import");

  await library.run("redo");
  await library.run("redo");
  expect(library.named("1.jpg").recipe).toMatchObject({ exposure: 0.9, contrast: 10 });
  await library.edit("2.jpg", { tint: 3 });
  expect(library.state.history.redo).toBeNull();
});

it("undoes a step only while it is the last one, when asked for by name", async () => {
  const library = await event();
  await library.edit("1.jpg", { exposure: 0.2 }, "drag");
  const { step } = library.state.history;
  await library.edit("1.jpg", { exposure: 0.5 }, "drag");
  expect(library.state.history.step).toBe(step);
  // Asked for while a later change is still in the queue.
  const later = library.run("rename_shoot", { id: library.state.shoots[0]!.id, name: "Gala" });
  expect(await library.run("undo", { step: step! })).toBeNull();
  await later;
  expect(library.named("1.jpg").recipe.exposure).toBe(0.5);
  await library.run("undo");
  expect(library.state.shoots[0]!.name).toBe("event");
  expect(await library.run("undo", { step: step! })).toMatchObject({ label: "Exposure" });
  expect(library.state.history).toMatchObject({ undo: "Import" });
  await library.run("redo");
  await library.run("redo");
  expect(library.state.shoots[0]!.name).toBe("Gala");
});

it("keeps the crop through other edits, refits it to a turned picture, and undoes both", async () => {
  const library = await event(1);
  const crop = { x: 0.25, y: 0, width: 0.5, height: 1 };
  await library.edit("1.jpg", { crop });
  await library.edit("1.jpg", { exposure: 1 });
  expect(library.named("1.jpg").recipe.crop).toEqual(crop);
  await library.edit("1.jpg", { straighten: 5 });
  const { recipe } = library.named("1.jpg");
  expect(recipe.crop).not.toEqual(crop);
  expect(cropIsFilled(recipe.crop!, library.named("1.jpg"), recipe)).toBe(true);
  await library.run("undo");
  expect(library.named("1.jpg").recipe).toMatchObject({ crop, exposure: 1, straighten: 0 });
  await library.run("redo");
  expect(library.named("1.jpg").recipe).toEqual(recipe);
});

it("removes one photo from the library and the selection, never the file", async () => {
  const library = await event();
  const [first, ...rest] = library.state.photos.map((photo) => photo.id);
  await library.run("set_selection", { ids: [first!, ...rest] });
  await library.run("remove_photos_from_library", { ids: [first!] });
  expect(library.state.selection).toEqual(rest);
  await stat(library.file("event/1.jpg"));
  await library.reopen();
  await library.run("restore_photos_to_library", { ids: [first!] });
  expect(names(library)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
});

it("brings back removed photos and shoots, by Undo or after a restart", async () => {
  const library = await event();
  await library.edit("2.jpg", { exposure: 1 });
  const shoot = library.state.shoots[0]!;
  await library.run("rename_shoot", { id: shoot.id, name: "Gala" });
  await library.run("remove_shoot", { id: shoot.id });
  expect(library.state).toMatchObject({ photos: [], shoots: [] });
  await library.run("undo");
  expect(names(library)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
  expect(library.state.shoots[0]).toMatchObject({ id: shoot.id, name: "Gala" });
  expect(await library.run("list_removed_photos")).toEqual([]);

  await library.run("redo");
  await library.reopen();
  const [batch] = await library.run("list_removed_photos");
  await library.run("restore_photos_to_library", { ids: batch!.photoIds });
  expect(library.state.shoots.map((s) => s.name)).toEqual(["Gala"]);
  expect(library.named("2.jpg")).toMatchObject({ shootId: shoot.id, recipe: { exposure: 1 } });
});

it("keeps a shoot that gained photos when its removal is done again", async () => {
  const library = await event(1);
  const shoot = library.state.shoots[0]!, [photo] = library.state.photos;
  const arrives = (id: string) => library.commands.service.add([{ ...photo!, id, name: `${id}.jpg`, path: library.file(`${id}.jpg`), shootId: shoot.id }], shoot, { import: { id: "i", done: 1 } });
  await arrives("early");
  await library.run("remove_shoot", { id: shoot.id });
  await library.run("undo");
  await arrives("new");
  await library.run("redo");
  expect(names(library)).toEqual(["new.jpg"]);
  expect(library.state.shoots.map(({ id }) => id)).toEqual([shoot.id]);
});

it("puts back the photos that are not here already", async () => {
  const library = await event(2);
  await library.edit("2.jpg", { exposure: 1 });
  const ids = library.state.photos.map((photo) => photo.id);
  await library.run("remove_photos_from_library", { ids });
  await library.run("import_photos", { paths: [library.file("event/1.jpg")] });
  expect(await library.run("restore_photos_to_library", { ids })).toEqual([ids[1]]);
  expect(names(library).sort()).toEqual(["1.jpg", "2.jpg"]);
  await library.run("undo");
  expect(names(library)).toEqual(["1.jpg"]);
  await library.run("redo");
  expect(library.named("2.jpg").recipe.exposure).toBe(1);
  await library.run("undo");
  expect(await library.run("restore_photos_to_library", { ids })).toEqual([ids[1]]);
  await expect(library.run("restore_photos_to_library", { ids })).rejects.toThrow("ALREADY_IMPORTED");
});

it("brings back an empty shoot with its name and Auto settings", async () => {
  const library = await event(1);
  const { id, auto } = library.state.shoots[0]!;
  await library.run("rename_shoot", { id, name: "Gala" });
  await library.run("set_shoot_auto", { id, auto: { ...auto, crop: true } });
  await library.run("remove_photos_from_library", { ids: [library.named("1.jpg").id] });
  await library.run("remove_shoot", { id });
  expect(library.state.shoots).toEqual([]);
  expect((await library.run("undo"))?.label).toBe("Remove Gala");
  expect(library.state).toMatchObject({ photos: [], shoots: [{ id, name: "Gala", auto: { crop: true } }] });
});

it("opens a catalog whose shoots still carry notes for an assistant", async () => {
  const library = await event(1);
  await library.commands.close();
  const saved = JSON.parse(await readFile(library.file("catalog.json"), "utf8"));
  Object.assign(saved.shoots[0].auto, { notes: "faces first", crop: true });
  await writeFile(library.file("catalog.json"), JSON.stringify(saved));
  await library.start();
  expect(library.state.photos).toHaveLength(1);
  expect(library.state.shoots[0]!.auto).toMatchObject({ crop: true });
  expect(library.state.shoots[0]!.auto).not.toHaveProperty("notes");
});

it("never loses the catalog over a number that can be found again", async () => {
  const library = await event(2);
  await library.commands.close();
  const saved = JSON.parse(await readFile(library.file("catalog.json"), "utf8"));
  Object.assign(saved.photos[0], { measures: { ...measures(), sharpness: null }, autoLight: { exposure: null } });
  await writeFile(library.file("catalog.json"), JSON.stringify(saved));
  await library.start();
  expect(library.commands.service.restoredBecause).toBeUndefined();
  expect(names(library)).toEqual(["1.jpg", "2.jpg"]);
  expect(library.named("1.jpg").autoLight).toBeUndefined();
});

it("resets to how the photo arrived, without losing its lens", async () => {
  const library = await event(1);
  const lensProfile = { id: "l", name: "50mm", source: "Lensfun", revision: "1", cameraCrop: 1, calibrationCrop: 1, aspect: 1.5, focal: 50, distortion: null, tca: null, vignette: null };
  await library.edit("1.jpg", { lensProfile, exposure: 1, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } });
  const { id, revision } = library.named("1.jpg");
  await library.run("reset_edits", { photos: [{ id, expectedRevision: revision }] });
  expect(library.named("1.jpg").recipe).toMatchObject({ lensProfile, exposure: 0, crop: null });
});

it("saves where a repair comes from", async () => {
  const library = await event(1);
  await library.edit("1.jpg", { spots: [{ id: "s", mode: "heal", points: [[0.5, 0.5]], radius: 0.01, feather: 50, opacity: 100, source: null }] });
  expect(library.named("1.jpg").recipe.spots[0]!.source).toEqual([0.1, 0.2]);
});

// A catalog as version 0.11 left it: a snapshot, a journal not yet folded in, and removed photos.
const oldRecipe = {
  exposure: 0, contrast: 0, brightness: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, hue: 0, saturation: 0, vibrance: 0, vignette: 0,
  sharpening: 0, noiseLuminance: 0, noiseColor: 0, lensProfile: null, lensDistortion: 0, lensVignette: 0, lensRed: 0, lensBlue: 0, rotation: 0, flipX: false, flipY: false, straighten: 0, crop: null,
};
const oldPhoto = (id: string, folder: string, more: object = {}) => ({
  id, path: `${folder}/${id}.jpg`, name: `${id}.jpg`, folder, width: 6000, height: 4000, format: "jpeg", size: 10, metadata: { Captured: at(1) },
  importedAt: at(100), modifiedAt: at(1), rating: 0, favorite: false, recipe: oldRecipe, revision: 0, history: [], future: [], ...more,
});
const activity = (n: number) => ({ id: `a${n}`, time: at(n), source: "UI", action: "Edit" });

it("opens a catalog from before shoots with everything in it", async () => {
  const library = await Library.create({}, async (directory) => {
    const wedding = path.join(directory, "Wedding"), party = path.join(directory, "Party");
    const write = (name: string, text: string) => writeFile(path.join(directory, name), text);
    await write("catalog.json", JSON.stringify({
      version: 1, epoch: "e1", selection: ["kept"], activity: [],
      photos: [
        oldPhoto("kept", wedding, { favorite: true, rating: 3 }),
        oldPhoto("turned", wedding, { recipe: { ...oldRecipe, brightness: 50, straighten: 10, crop: { x: 0, y: 0, width: 1, height: 1 } }, history: [oldRecipe] }),
        oldPhoto("later", party),
      ],
    }));
    await write("catalog.json.journal", [
      { e: "e1", a: activity(1), up: [{ id: "later", set: { recipe: { ...oldRecipe, vignette: 30 }, revision: 1 }, h: { drop: 0, keep: 0, add: [oldRecipe] } }], rm: [] },
      { e: "e1", a: activity(2), up: [{ id: "later", set: { favorite: true } }], rm: [] },
      { e: "e1", a: activity(3), up: [oldPhoto("added", party)], rm: [], at: { added: 0 } },
      { e: "stale", a: activity(4), up: [], rm: ["kept"] },
    ].map((line) => `${JSON.stringify(line)}\n`).join(""));
    await write("catalog.json.trash.json", JSON.stringify({
      version: 1, batches: [{ id: "b", removedAt: new Date().toISOString(), entries: [{ photo: oldPhoto("gone", wedding, { favorite: true }), index: 0 }] }],
    }));
  });
  expect(library.state.shoots.map((shoot) => shoot.name).sort()).toEqual(["Party", "Wedding"]);
  expect(library.state.selection).toEqual(["kept"]);
  expect(library.named("kept.jpg")).toMatchObject({ flag: "pick", rating: 3, capturedAt: at(1) });
  expect(library.named("later.jpg")).toMatchObject({ flag: "pick", revision: 1, recipe: { vignette: -30 } });
  expect(library.named("added.jpg").shootId).toBe(library.named("later.jpg").shootId);
  const turned = library.named("turned.jpg").recipe;
  expect(turned).toMatchObject({ exposure: 0.5, straighten: 10 });
  // The old crop was all of the upright part, which sits inside the turned frame.
  expect(turned.crop!.width).toBeCloseTo(0.8, 1);
  expect(turned.crop!.x).toBeCloseTo((1 - turned.crop!.width) / 2, 5);

  // Removed photos join the shoot made from their folder.
  await library.run("restore_photos_to_library", { ids: ["gone"] });
  expect(library.named("gone.jpg")).toMatchObject({ flag: "pick", shootId: library.named("kept.jpg").shootId });

  const kept = JSON.parse(await readFile(library.file("catalog.json.before-upgrade", "catalog.json"), "utf8"));
  expect(kept.version).toBe(1);
  await stat(library.file("catalog.json.before-upgrade", "catalog.json.journal"));
  await library.reopen();
  expect(library.state.photos).toHaveLength(5);
  expect(library.state.shoots).toHaveLength(2);
});

it("falls back to the last good copy when the catalog is damaged", async () => {
  const library = await event();
  await library.commands.service.checkpoint();
  await library.edit("1.jpg", { exposure: 1 });
  await library.commands.close();
  await writeFile(library.file("catalog.json"), "{ half a cat");
  await library.start();
  expect(library.commands.service.restoredBecause).toBe("damaged");
  expect(names(library)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
});

describe("in another time zone", () => {
  const zone = process.env.TZ;
  beforeAll(() => { process.env.TZ = "Europe/Berlin"; });
  afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

  it("finds the moved RAW files of an old catalog, wherever it kept them", async () => {
    expect(new Date(at(0)).getTimezoneOffset()).toBe(-120);
    // The camera showed 11:00; the old version stored that moment in UTC, the engine now reports what the camera showed.
    const stored = at(0), shown = at(2 * 3600);
    const library = await Library.create({}, async (directory) => {
      const folder = path.join(directory, "in");
      await mkdir(folder);
      const raw = async (id: string, name = `${id}.dng`) => {
        await writeFile(path.join(folder, name), JSON.stringify({ taken: name.endsWith("dng") ? shown : stored }));
        const { size, mtime } = await stat(path.join(folder, name));
        return oldPhoto(id, folder, { path: path.join(folder, name), name, size, modifiedAt: mtime.toISOString(), metadata: { Captured: stored }, rating: 5 });
      };
      const write = (name: string, value: string) => writeFile(path.join(directory, name), value);
      await write("catalog.json", JSON.stringify({ version: 1, epoch: "e", photos: [await raw("a"), await raw("jpeg", "jpeg.jpg")] }));
      await write("catalog.json.journal", `${JSON.stringify({ e: "e", up: [await raw("b"), { id: "a", set: { rating: 4 } }], rm: [] })}\n`);
      await write("catalog.json.trash.json", JSON.stringify({ version: 1, batches: [{ id: "t", removedAt: new Date().toISOString(), entries: [{ photo: await raw("c"), index: 0 }] }] }));
    });
    await library.run("restore_photos_to_library", { ids: ["c"] });
    expect(library.named("a.dng")).toMatchObject({ capturedAt: shown, metadata: { Captured: shown } });
    // Once only: reading it again changes nothing.
    await library.reopen();
    expect(library.named("a.dng").capturedAt).toBe(shown);
    await move(library.file("in"), library.file("moved"));
    await library.commands.originals.check();
    const result = await library.run("import_photos", { paths: [library.file("moved")] });
    expect(result.imported).toEqual([]);
    expect(result.found.sort()).toEqual(["a", "b", "c", "jpeg"]);
    expect(library.named("a.dng").rating).toBe(4);
  });
});

it("starts the copy of an old catalog again when it was cut short", async () => {
  const library = await Library.create({}, async (directory) => {
    await mkdir(path.join(directory, "catalog.json.before-upgrade.part"));
    await writeFile(path.join(directory, "catalog.json"), JSON.stringify({ version: 1, photos: [] }));
  });
  expect(await readdir(library.file("catalog.json.before-upgrade"))).toEqual(["catalog.json"]);
  expect((await readdir(library.directory)).some((name) => name.endsWith(".part"))).toBe(false);
});

it("applies each line of the journal whole, up to the first that is damaged", async () => {
  const day = at(0), photo = (id: string) => oldPhoto(id, "/in", { path: `/in/${id}.jpg`, name: `${id}.jpg`, size: 1, modifiedAt: day });
  const library = await Library.create({}, async (directory) => {
    const lines = [
      { e: "e", up: [{ id: "a", set: { rating: 1 } }, photo("c")], rm: ["b"] },
      { e: "other", up: [{ id: "a", set: { rating: 9 } }], rm: [] },
      { e: "e", up: [{ id: "a", set: { rating: 2 } }, { id: "c", set: { rating: 3 } }, photo("b")], rm: [] },
      // Its second part is about a photo that this very line takes away.
      { e: "e", up: [{ id: "a", set: { rating: 5 } }, { id: "c", set: { rating: 5 } }], rm: ["c"] },
      { e: "e", up: [{ id: "a", set: { rating: 4 } }], rm: [] },
    ];
    await writeFile(path.join(directory, "catalog.json"), JSON.stringify({ version: 1, epoch: "e", photos: [photo("a"), photo("b")] }));
    await writeFile(path.join(directory, "catalog.json.journal"), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  });
  expect(library.state.photos.map(({ id, rating }) => [id, rating]).sort()).toEqual([["a", 2], ["b", 0], ["c", 3]]);
});
