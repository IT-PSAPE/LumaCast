import { expect, it } from "vitest";
import { isInside, sharedFolder } from "@lumacast/photo-model";

it("finds the folder that holds all others", () => {
  expect(sharedFolder(["/a/Gala/card 1", "/a/Gala/card 2/raw"])).toBe("/a/Gala");
  expect(sharedFolder(["/a/Gala", "/a/Gala 2"])).toBe("/a");
  expect(sharedFolder(["E:\\Gala\\1", "E:\\Gala\\2"])).toBe("E:\\Gala");
  expect(sharedFolder(["/a", "/b"])).toBe("");
  expect(sharedFolder([])).toBe("");
});

it("takes a folder of a similar name for another one", () => {
  expect(isInside("/a/Gala/1.jpg", "/a/Gala")).toBe(true);
  expect(isInside("/a/Gala 2/1.jpg", "/a/Gala")).toBe(false);
  expect(isInside("E:\\1.jpg", "E:\\")).toBe(true);
});
