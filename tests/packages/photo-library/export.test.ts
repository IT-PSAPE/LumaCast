import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { at, fakeEngine, Library, until } from "./support";

it("exports without overwriting, sharpens smaller pictures, and reports each failure", async () => {
  const encode = vi.fn(fakeEngine().encode);
  const library = await Library.create({
    encode: (request) => (request.path.endsWith("2.jpg") ? Promise.reject(new Error("cannot be read")) : encode(request)),
  });
  for (const n of [1, 2, 3]) await library.shot(`in/${n}.jpg`, { taken: at(n) });
  await library.shot("in/sub/1.jpg", { taken: at(9) });
  await library.run("import_photos", { paths: [library.file("in")] });
  await mkdir(library.file("out"));
  await writeFile(library.file("out/1.jpg"), "mine");
  const ids = library.state.photos.map((photo) => photo.id);
  const job = await library.run("export_photos", { ids, directory: library.file("out"), maxDimension: 2048 });
  await library.commands.exports.idle();
  const done = library.commands.exports.get(job.id);
  expect(done).toMatchObject({ status: "completed", done: 4, errors: [{ message: "2.jpg: cannot be read" }] });
  expect(done.outputs.map((file) => path.basename(file)).sort()).toEqual(["1-1.jpg", "1-2.jpg", "3.jpg"]);
  expect((await readdir(library.file("out"))).sort()).toEqual(["1-1.jpg", "1-2.jpg", "1.jpg", "3.jpg"]);
  expect(await readFile(library.file("out/1.jpg"), "utf8")).toBe("mine");
  expect(encode).toHaveBeenCalledWith(expect.objectContaining({ maxEdge: 2048, sharpen: true, format: "jpeg", quality: 90, withinOriginal: true }));
});

it("names an export after the photo, whoever asks for it", async () => {
  const library = await Library.create();
  await library.run("import_photos", { paths: [await library.shot("in/1.jpg", { taken: at(1) })] });
  await mkdir(library.file("out"));
  for (let i = 0; i < 2; i++) await library.run("export_photos", { ids: [library.named("1.jpg").id], directory: library.file("out") });
  await library.commands.exports.idle();
  expect((await readdir(library.file("out"))).sort()).toEqual(["1-1.jpg", "1.jpg"]);
});

it("decides all names before it starts, so a photo that fails leaves its number unused", async () => {
  const library = await Library.create({ encode: (request) => (request.path.endsWith("2.jpg") ? Promise.reject(new Error("cannot be read")) : fakeEngine().encode(request)) });
  for (const n of [1, 2, 3]) await library.shot(`in/${n}.jpg`, { taken: at(n) });
  await library.run("import_photos", { paths: [library.file("in")] });
  // As the person has them on screen, whatever the library's order.
  const ids = library.state.photos.map((photo) => photo.id).reverse(), directory = library.file("out");
  await mkdir(directory);
  await writeFile(library.file("out/Gala-001.jpg"), "mine");
  await library.run("export_photos", { ids, directory, naming: { base: "custom", custom: "Gala", suffix: "number" } });
  // Waits behind the first, and sees what that wrote.
  await library.run("export_photos", { ids: [ids[0]!], directory, naming: { base: "custom", custom: "Gala", suffix: "number", start: 3 } });
  await library.commands.exports.idle();
  expect((await readdir(directory)).sort()).toEqual(["Gala-001-1.jpg", "Gala-001.jpg", "Gala-003-1.jpg", "Gala-003.jpg"]);
  expect(await readFile(library.file("out/Gala-001-1.jpg"), "utf8")).toBe("3.jpg jpeg");
  expect(await readFile(library.file("out/Gala-001.jpg"), "utf8")).toBe("mine");
});

it("measures photos only when no export is at work", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const measure = vi.fn(fakeEngine().measure);
  const library = await Library.create({ measure, encode: async () => { await gate; return Buffer.from("x"); } });
  await library.run("import_photos", { paths: [await library.shot("in/1.jpg", { taken: at(1) })] });
  await until(() => measure.mock.calls.length > 0);
  expect(measure).toHaveBeenCalledOnce();
  await mkdir(library.file("out"));
  await library.run("export_photos", { ids: [library.named("1.jpg").id], directory: library.file("out") });
  // The export is at work before the next photo arrives, however slow the machine is.
  await library.run("import_photos", { paths: [await library.shot("in/2.jpg", { taken: at(2) })] });
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(measure).toHaveBeenCalledOnce();
  release();
  await until(() => measure.mock.calls.length > 1);
  expect(measure).toHaveBeenCalledTimes(2);
});

it("never exports another picture under an old photo's edits", async () => {
  const library = await Library.create();
  const file = await library.shot("card/1.jpg", { taken: at(1) });
  await library.run("import_photos", { paths: [file] });
  // The card is used again before anything looked at the file.
  await library.shot("card/1.jpg", { taken: at(500), pad: 9 });
  await mkdir(library.file("out"));
  const job = await library.run("export_photos", { ids: [library.named("1.jpg").id], directory: library.file("out") });
  await library.commands.exports.idle();
  expect(library.commands.exports.get(job.id)).toMatchObject({ status: "failed", errors: [{ message: "1.jpg: the original is not where it was" }] });
  expect(await readdir(library.file("out"))).toEqual([]);
  await until(() => library.named("1.jpg").missing === true);
});

it("tries again only what failed, with the edits and names of then, and only once", async () => {
  let broken = true;
  const encode = vi.fn(async (request: Parameters<ReturnType<typeof fakeEngine>["encode"]>[0]) => {
    if (broken && request.path.endsWith("2.jpg")) throw new Error("cannot be read");
    return Buffer.from(`${path.basename(request.path)} ${(request.recipe as { exposure: number }).exposure}`);
  });
  const library = await Library.create({ encode });
  for (const n of [1, 2, 3]) await library.shot(`in/${n}.jpg`, { taken: at(n) });
  await library.run("import_photos", { paths: [library.file("in")] });
  const directory = library.file("out"), { exports } = library.commands;
  await mkdir(directory);
  const first = await library.run("export_photos", { ids: library.state.photos.map(({ id }) => id), directory, naming: { base: "custom", custom: "Gala", suffix: "number" } });
  await exports.idle();
  expect((await readdir(directory)).sort()).toEqual(["Gala-001.jpg", "Gala-003.jpg"]);
  const second = library.named("2.jpg");
  await library.run("apply_batch_edits", { edits: [{ id: second.id, expectedRevision: second.revision, patch: { exposure: 2 } }] });

  // The folder is away for a moment. Nothing is lost by asking.
  await rename(directory, library.file("away"));
  await expect(library.run("retry_export", { id: first.id })).rejects.toThrow("ENOENT");
  await rename(library.file("away"), directory);
  // It fails once more, and can be tried once more.
  const next = await library.run("retry_export", { id: first.id });
  await exports.idle();
  expect(exports.get(next.id)).toMatchObject({ status: "failed", total: 1, canRetry: true });
  expect(exports.get(first.id).canRetry).toBeUndefined();
  broken = false;
  // Asked for twice at once, it is done once.
  const asked = await Promise.allSettled([1, 2].map(() => library.run("retry_export", { id: next.id })));
  expect(asked.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  await exports.idle();
  expect(library.state.jobs.map(({ status, canRetry }) => [status, canRetry])).toEqual([["completed", undefined], ["failed", undefined], ["completed", undefined]]);
  expect((await readdir(directory)).sort()).toEqual(["Gala-001.jpg", "Gala-002.jpg", "Gala-003.jpg"]);
  expect(await readFile(library.file("out/Gala-002.jpg"), "utf8")).toBe("2.jpg 0");
});

it("offers nothing again of an export that was cancelled", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const library = await Library.create({ encode: async (request) => { if (request.path.endsWith("1.jpg")) throw new Error("cannot be read"); await gate; return Buffer.from("x"); } });
  for (const n of [1, 2, 3, 4]) await library.shot(`in/${n}.jpg`, { taken: at(n) });
  await library.run("import_photos", { paths: [library.file("in")] });
  await mkdir(library.file("out"));
  const job = await library.run("export_photos", { ids: library.state.photos.map(({ id }) => id), directory: library.file("out") });
  await until(() => library.commands.exports.get(job.id).errors.length === 1);
  library.commands.exports.cancel(job.id);
  release();
  await library.commands.exports.idle();
  expect(library.commands.exports.get(job.id).canRetry).toBeUndefined();
  await expect(library.run("retry_export", { id: job.id })).rejects.toThrow("NOT_FOUND");
});
