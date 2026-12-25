import { expect, it } from "vitest";
import { choosePicks, suggestCrop } from "@lumacast/photo-library";
import { defaultAutoSettings, neutralRecipe, type CropShape, type Face, type PhotoMeasures } from "@lumacast/photo-model";
import { at, autoLight, Library, measures } from "./support";

const face = (x: number, y: number, size = 0.08): Face => ({ x, y, width: size, height: size * 1.5, confidence: 0.9, sharpness: 70 });

it("picks the best of each moment and rejects failed frames", () => {
  const photo = (id: string, seconds: number, some: Partial<PhotoMeasures>, flag: "pick" | "reject" | null = null) => ({ id, time: at(seconds), taken: !id.startsWith("undated"), flag, measures: measures(some) });
  const flags = choosePicks([
    photo("burst-good", 0, { sharpness: 60, fingerprint: "ff00ff00ff00ff00" }),
    photo("burst-blurred", 0, { sharpness: 12, fingerprint: "ff00ff00ff00ff03" }),
    photo("burst-best", 1, { sharpness: 80, fingerprint: "ff00ff00ff00ff01" }),
    photo("blurred", 60, { sharpness: 12, fingerprint: "00ff00ff00ff00ff" }),
    photo("black", 90, { brightness: 0.01, blackShare: 0.97, fingerprint: "123456789abcdef0" }),
    photo("lone", 120, { sharpness: 65, fingerprint: "f0f0f0f0f0f0f0f0" }),
    photo("soft-face", 150, { sharpness: 90, fingerprint: "0ff00ff00ff00ff0", faces: [{ ...face(0.4, 0.3), sharpness: 25 }] }),
    // Alike, and saved in the same second, but nobody knows when they were taken.
    photo("undated-1", 170, { fingerprint: "00000000ffffffff" }),
    photo("undated-2", 170, { fingerprint: "00000fffffffffff" }),
    photo("faces-best", 185, { fingerprint: "3c3c3c3c3c3c3c3c", faces: [{ ...face(0.4, 0.3), sharpness: 90 }] }),
    photo("faces-other", 186, { fingerprint: "3c3c3c3c3c3c3c3d", faces: [{ ...face(0.4, 0.3), sharpness: 65 }] }),
    photo("faces-soft", 187, { fingerprint: "3c3c3c3c3c3c3c3f", faces: [{ ...face(0.4, 0.3), sharpness: 45 }] }),
    photo("theirs", 200, { sharpness: 50, fingerprint: "aaaaaaaaaaaaaaaa" }, "pick"),
    photo("theirs-twin", 201, { sharpness: 90, fingerprint: "aaaaaaaaaaaaaaab" }),
  ]);
  // Good frames beside a pick stay open; so does a sharp picture with a soft face.
  expect(Object.fromEntries(flags)).toEqual({
    "burst-blurred": "reject", "burst-best": "pick", blurred: "reject", black: "reject", lone: "pick", "undated-1": "pick", "undated-2": "pick",
    "faces-best": "pick", "faces-soft": "reject",
  });
});

it("prefers the frame that needs less brightening, but never a blurred one", () => {
  const frames = (...some: Partial<PhotoMeasures>[]) => some.map((one, i) => ({ id: ["dark", "normal", "blurred"][i]!, time: at(i), taken: true, flag: null, measures: measures(one) }));
  // The flash did not fire: the frame is dark, and as sharp as can be.
  expect(choosePicks(frames({ sharpness: 100, brightness: 0.14 }, { sharpness: 88, brightness: 0.4 }, { sharpness: 15, brightness: 0.42 })).get("normal")).toBe("pick");
  expect(choosePicks(frames({ sharpness: 100, brightness: 0.06 }, { sharpness: 35, brightness: 0.4 }, { sharpness: 15, brightness: 0.42 })).get("dark")).toBe("pick");
  const faces = (sharpness: number) => [{ ...face(0.4, 0.3), sharpness }];
  expect(choosePicks(frames({ faces: faces(100), brightness: 0.1 }, { faces: faces(80), brightness: 0.35 }, { faces: faces(20), brightness: 0.4 })).get("normal")).toBe("pick");
  // Brighter than needed is no better.
  expect(choosePicks(frames({ sharpness: 90, brightness: 0.5 }, { sharpness: 80, brightness: 0.8, whiteShare: 0.1 }, { sharpness: 15 })).get("dark")).toBe("pick");
});

const image = { width: 6000, height: 4000 };
const suggested = (shape: CropShape, faces: Face[]) => suggestCrop(image, neutralRecipe(), shape, faces);

it("frames people without cutting anyone", () => {
  const people = [face(0.3, 0.3), face(0.42, 0.35), face(0.5, 0.28)];
  for (const [shape, ratio, least] of [["original", 1.5, 0.649], ["1:1", 1, 0.649], ["4:5", 0.8, 0.53], ["16:9", 16 / 9, 0.649]] as const) {
    const { crop, everyone } = suggested(shape, people)!;
    expect(everyone).toBe(true);
    expect((crop.width * image.width) / (crop.height * image.height)).toBeCloseTo(ratio, 2);
    expect(crop.width * crop.height).toBeGreaterThanOrEqual(least);
    for (const one of people) {
      expect(one.x).toBeGreaterThan(crop.x);
      expect(one.x + one.width).toBeLessThan(crop.x + crop.width);
      expect(one.y - 0.4 * one.height).toBeGreaterThan(crop.y);
      // Room for the body, not only the head.
      expect(crop.y + crop.height).toBeGreaterThan(Math.min(0.99, one.y + 4 * one.height));
    }
  }
  // They are left of the middle, so some of the right side goes.
  const { crop } = suggested("original", people)!;
  expect(crop.x + crop.width).toBeLessThan(0.98);
});

it("leaves a picture alone when it is not clearly of the faces in it", () => {
  expect(suggested("original", [])).toBeNull();
  expect(suggested("original", [{ ...face(0.4, 0.4), confidence: 0.76 }])).toBeNull();
  expect(suggested("4:5", [face(0.1, 0.4, 0.02), face(0.5, 0.4, 0.02), face(0.8, 0.4, 0.02)])).toBeNull();
});

it("places a shape that cannot hold everyone over the people, at its largest", () => {
  const { crop, everyone } = suggested("4:5", [face(0.05, 0.3), face(0.4, 0.3), face(0.7, 0.3)])!;
  expect(everyone).toBe(false);
  expect(crop.height).toBeCloseTo(1, 5);
  expect(crop.x + crop.width / 2).toBeCloseTo(0.415, 2);
  // A face counts even when it is far smaller than the others.
  expect(suggested("4:5", [face(0.6, 0.3, 0.1), face(0.02, 0.3, 0.02)])!.everyone).toBe(false);
});

async function shoot() {
  const library = await Library.create();
  const some = { fingerprint: "ff00ff00ff00ff00", tilt: 2, faces: [face(0.2, 0.3)] };
  await library.shot("Gala/1.jpg", { taken: at(0), measures: { ...some, faces: [{ ...face(0.2, 0.3), sharpness: 30 }] } });
  await library.shot("Gala/2.jpg", { taken: at(1), measures: { ...some, sharpness: 80 } });
  await library.shot("Gala/3.jpg", { taken: at(60), measures: { sharpness: 75, tilt: -3 } });
  await library.run("import_photos", { paths: [library.file("Gala")] });
  const auto = async (more: object, redo = false) => {
    await library.run("start_auto", { ids: library.state.photos.map((photo) => photo.id), settings: { ...defaultAutoSettings(), ...more }, redo });
    await library.commands.auto.idle();
    return library.commands.service.auto;
  };
  return { library, auto };
}

it("runs Auto over a shoot as one undo step", async () => {
  const { library, auto } = await shoot();
  const before = library.state.photos.map(({ flag, recipe }) => ({ flag, recipe }));
  const job = await auto({ pick: true, crop: true, cropShape: "4:5", look: { id: "natural", amount: 60 } });
  expect(job).toMatchObject({ status: "completed", total: 3, done: 3, picked: 2, rejected: 1, edited: 2, skipped: 1, failed: 0 });
  expect(library.named("1.jpg")).toMatchObject({ flag: "reject", revision: 0 });
  expect(library.named("2.jpg")).toMatchObject({ flag: "pick", revision: 1, recipe: { ...autoLight, straighten: 2, look: { id: "natural", amount: 60 } } });
  expect(library.named("2.jpg").recipe.crop).not.toBeNull();
  expect((await library.run("undo"))?.label).toContain("Auto");
  expect(library.state.photos.map(({ flag, recipe }) => ({ flag, recipe }))).toEqual(before);
  expect(library.state.history.undo).toBe("Import");
});

it("says how far choosing the picks is before it edits", async () => {
  const library = await Library.create();
  await library.run("import_photos", { paths: [await library.shot("in/1.jpg", { taken: at(1) }), await library.shot("in/2.jpg", { taken: at(60) })] });
  const seen: string[] = [];
  library.commands.service.on("change", () => { const { auto } = library.state; if (auto) seen.push(`${auto.phase} ${auto.measured} ${auto.done}`); });
  const ids = library.state.photos.map((photo) => photo.id), settings = { ...defaultAutoSettings(), pick: true, light: true };
  expect(await library.run("start_auto", { ids, settings })).toMatchObject({ phase: "choosing", measured: 0, total: 2 });
  await library.commands.auto.idle();
  expect(seen).toEqual(expect.arrayContaining(["choosing 1 0", "choosing 2 0", "editing 2 1", "editing 2 2"]));
  expect(await library.run("start_auto", { ids, settings: { ...settings, pick: false } })).toMatchObject({ phase: "editing" });
  await library.commands.auto.idle();
});

it("leaves alone what a person set, unless asked to do it again", async () => {
  const { library, auto } = await shoot();
  await library.edit("1.jpg", { exposure: 1.5 });
  await library.edit("2.jpg", { crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } });
  await library.run("update_photos_metadata", { ids: [library.named("1.jpg").id], flag: "pick" });
  await auto({ pick: true, crop: true });
  expect(library.named("1.jpg")).toMatchObject({ flag: "pick", recipe: { exposure: 1.5, contrast: 0 } });
  // The person's pick stands for the moment, so its twin gets no flag.
  expect(library.named("2.jpg")).toMatchObject({ flag: null, recipe: { ...autoLight, straighten: 0, crop: { x: 0.1 } } });
  expect(library.named("3.jpg").recipe).toMatchObject({ ...autoLight, straighten: -3 });
  await auto({}, true);
  expect(library.named("1.jpg").recipe.exposure).toBe(autoLight.exposure);
});

it("does not call a photo edited when its frame is right as it is", async () => {
  const library = await Library.create();
  await library.shot("Gala/1.jpg", { taken: at(0), measures: { faces: [face(0.35, 0.18, 0.3)] } });
  await library.run("import_photos", { paths: [library.file("Gala")] });
  await library.run("start_auto", { ids: [library.named("1.jpg").id], settings: { ...defaultAutoSettings(), pick: false, light: false, straighten: false, crop: true } });
  await library.commands.auto.idle();
  expect(library.commands.service.auto).toMatchObject({ edited: 0, skipped: 0 });
  expect(library.named("1.jpg").recipe.crop).toBeNull();
});
