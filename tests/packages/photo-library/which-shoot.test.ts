import { expect, it } from "vitest";
import { defaultAutoSettings, type Shoot } from "@lumacast/photo-model";
import { chooseShoot } from "../../../packages/photo-library/src/which-shoot";

const HOUR = 3600_000;
const shoot = (name: string): Shoot => ({ id: name, name, createdAt: "", auto: defaultAutoSettings() });
const gala = shoot("Gala"), fair = shoot("Fair");
const same = { shoot: gala, same: true }, around = { shoot: gala, same: false };
// Every shoot has one photo, taken at 0.
const clues = { here: [], taken: [HOUR], takenIn: () => [0], hereKnown: true, allRead: true };

it.each<[string, Partial<Parameters<typeof chooseShoot>[0]>, Shoot | null | undefined]>([
  ["nothing points anywhere", {}, null],
  ["it came from this folder", { from: same }, gala],
  ["it came from this folder, long ago", { from: same, taken: [100 * HOUR] }, gala],
  ["it came from this folder, and the rest is not read", { from: same, allRead: false }, gala],
  ["it came from a folder around", { from: around, taken: [12 * HOUR] }, gala],
  ["it came from a folder around, long ago", { from: around, taken: [HOUR, 13 * HOUR] }, null],
  ["a late one is found before all are read", { from: around, taken: [13 * HOUR], allRead: false }, null],
  ["the rest could still be late", { from: around, allRead: false }, undefined],
  ["photos of one shoot are here", { here: [fair] }, fair],
  ["photos of one shoot are here, from long ago", { here: [fair], taken: [13 * HOUR] }, null],
  ["photos of two shoots are here", { here: [fair, gala], from: around }, null],
  ["photos here say more than a folder around", { here: [fair], from: around }, fair],
  ["this folder says more than photos here", { here: [fair], from: same }, gala],
  ["what is here is not known yet", { from: same, hereKnown: false, allRead: false }, undefined],
  ["it was begun", { begun: gala, here: [fair] }, gala],
  ["it was begun, but the card holds a later event", { begun: gala, taken: [100 * HOUR] }, null],
  ["a person asked for another name", { from: same, name: "Evening" }, null],
  ["a person asked for its name", { from: same, name: "Gala" }, gala],
])("chooses the shoot when %s", (_case, some, expected) => {
  expect(chooseShoot({ ...clues, ...some })).toBe(expected);
});
