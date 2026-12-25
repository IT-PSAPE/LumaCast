import { expect, it } from "vitest";
import { exportNames, exportNamingSchema, readExportNaming, type ExportNaming } from "@lumacast/photo-model";

const shot = (name: string, capturedAt: string | null = "2026-05-12T21:30:00.000Z") => ({ name, capturedAt, modifiedAt: "2026-06-01T08:00:00.000Z" });
const names = (naming: Partial<ExportNaming>, files: string[] = ["DSC_1.NEF", "DSC_2.NEF"], taken: string[] = []) =>
  exportNames(files.map((file) => shot(file)), exportNamingSchema.parse(naming), "jpeg", taken);

it.each<[Partial<ExportNaming>, string]>([
  [{}, "DSC_1.jpg"],
  [{ prefix: "Gala" }, "Gala-DSC_1.jpg"],
  [{ prefix: "Gala_" }, "Gala_DSC_1.jpg"],
  [{ base: "custom", custom: "Autumn Dinner", suffix: "number" }, "Autumn Dinner-001.jpg"],
  [{ base: "custom", custom: "Autumn Dinner", suffix: "number", start: 1200 }, "Autumn Dinner-1200.jpg"],
  [{ suffix: "date" }, "DSC_1-2026-05-12.jpg"],
  [{ suffix: "text", text: "web" }, "DSC_1-web.jpg"],
  [{ suffix: "text", text: "_web" }, "DSC_1_web.jpg"],
  [{ base: "custom", custom: " . ", suffix: "number" }, "DSC_1-001.jpg"],
  [{ base: "custom", custom: "Smith/Jones: \"I do\"?" }, "Smith-Jones- -I do--.jpg"],
  [{ base: "custom", custom: "../../etc" }, "-..-etc.jpg"],
  [{ base: "custom", custom: "con" }, "con-.jpg"],
  [{ base: "custom", custom: "Nul.a" }, "Nul-.a.jpg"],
])("names a file by %j", (naming, expected) => {
  expect(names(naming)[0]).toBe(expected);
});

it("numbers in the order given, with as many digits as the last one needs", () => {
  expect(names({ base: "custom", custom: "A", suffix: "number", start: 9999 })).toEqual(["A-09999.jpg", "A-10000.jpg"]);
});

it("gives no name twice, nor one that is taken, whatever its case", () => {
  expect(names({}, ["1.jpg", "sub.1.NEF", "1.NEF", "1.CR2"], ["1.JPG", "1-2.jpg"])).toEqual(["1-1.jpg", "sub.1.jpg", "1-3.jpg", "1-4.jpg"]);
  expect(names({ base: "custom", custom: "Gala" }, Array(5000).fill("1.jpg")).at(-1)).toBe("Gala-4999.jpg");
});

it("shortens the name, never the number", () => {
  const [first, second] = names({ base: "custom", custom: "ภ".repeat(80), prefix: "ภ".repeat(40), suffix: "number" });
  expect(new TextEncoder().encode(first).length).toBeLessThan(240);
  expect(first).toMatch(/-001\.jpg$/);
  expect(second).toMatch(/-002\.jpg$/);
});

it("keeps to what a disk takes with a long prefix and text, and shortens the text first", () => {
  const [first, second] = names({ prefix: "\u6771".repeat(40), suffix: "text", text: "\u4eac".repeat(80) });
  for (const name of [first, second]) expect(new TextEncoder().encode(name).length).toBeLessThan(240);
  expect(first).toContain("\u6771".repeat(40));
  expect(first).toContain("\u4eac");
  expect(second).not.toBe(first);
  const [emoji] = names({ prefix: "\u{1f337}".repeat(20), suffix: "text", text: "\u{1f337}".repeat(40) });
  expect(new TextEncoder().encode(emoji).length).toBeLessThan(240);
  expect(emoji).not.toContain("\ufffd");
});

it("uses the file's date for a photo without one", () => {
  expect(exportNames([shot("1.jpg", null)], exportNamingSchema.parse({ suffix: "date" }), "webp")).toEqual(["1-2026-06-01.webp"]);
});

it("reads what was remembered, also from before there was more than a suffix", () => {
  expect(readExportNaming("-web")).toMatchObject({ base: "original", suffix: "text", text: "-web" });
  expect(readExportNaming("")).toMatchObject({ suffix: "none" });
  expect(readExportNaming({ base: "custom", custom: "Gala", suffix: "number" })).toMatchObject({ custom: "Gala", start: 1 });
  for (const damaged of [undefined, null, 5, { base: "x" }]) expect(readExportNaming(damaged)).toEqual(exportNamingSchema.parse({}));
});
