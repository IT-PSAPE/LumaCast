import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { at, fakeEngine, Library } from "./support";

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
  const job = await library.run("export_photos", { ids, directory: library.file("out"), maxDimension: 2048, suffix: "" });
  await library.commands.exports.idle();
  const done = library.commands.exports.get(job.id);
  expect(done).toMatchObject({ status: "completed", done: 4, errors: [{ message: "2.jpg: cannot be read" }] });
  expect(done.outputs.map((file) => path.basename(file)).sort()).toEqual(["1-1.jpg", "1-2.jpg", "3.jpg"]);
  expect((await readdir(library.file("out"))).sort()).toEqual(["1-1.jpg", "1-2.jpg", "1.jpg", "3.jpg"]);
  expect(await readFile(library.file("out/1.jpg"), "utf8")).toBe("mine");
  expect(encode).toHaveBeenCalledWith(expect.objectContaining({ maxEdge: 2048, sharpen: true, format: "jpeg", quality: 90 }));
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

it("still takes the suffix of earlier versions", async () => {
  const library = await Library.create();
  await library.run("import_photos", { paths: [await library.shot("in/1.jpg", { taken: at(1) })] });
  await mkdir(library.file("out"));
  await library.run("export_photos", { ids: [library.named("1.jpg").id], directory: library.file("out"), suffix: "-web" });
  await library.commands.exports.idle();
  expect(await readdir(library.file("out"))).toEqual(["1-web.jpg"]);
});

it("measures photos only when no export is at work", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const measure = vi.fn(fakeEngine().measure);
  const library = await Library.create({ measure, encode: async () => { await gate; return Buffer.from("x"); } });
  await library.run("import_photos", { paths: [await library.shot("in/1.jpg", { taken: at(1) })] });
  await mkdir(library.file("out"));
  await library.run("export_photos", { ids: [library.named("1.jpg").id], directory: library.file("out") });
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(measure).not.toHaveBeenCalled();
  release();
  await vi.waitFor(() => expect(measure).toHaveBeenCalledOnce());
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
  await vi.waitFor(() => expect(library.named("1.jpg").missing).toBe(true));
});
