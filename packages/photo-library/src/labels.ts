import { adjustmentControls, recipeGroups, type MetadataPatch, type Recipe } from "@lumacast/photo-model";

// Short names for what Undo would take back.

export const plural = (verb: string, count: number) => (count === 1 ? verb : `${verb} ${count} photos`);

const single = new Map<string, string>([
  ...adjustmentControls.map(([key, label]) => [key, label] as const),
  ["look", "Look"], ["curves", "Curve"], ["mixer", "Color mix"], ["grading", "Grading"], ["monochrome", "Black and white"],
  ["masks", "Masks"], ["spots", "Retouch"], ["lensProfile", "Lens"], ["lensProfileOn", "Lens"],
]);
const groups = [["White balance", ["temperature", "tint"]], ["Crop", recipeGroups.crop], ["Light", [...recipeGroups.light, "vibrance"]], ["Lens", ["lensProfile", ...recipeGroups.lens]]] as const;

export function editLabel(patches: Partial<Recipe>[]): string {
  const keys = new Set(patches.flatMap((patch) => Object.keys(patch)));
  const [only] = keys;
  const name = (keys.size === 1 && single.get(only!)) || groups.find(([, members]) => [...keys].every((key) => (members as readonly string[]).includes(key)))?.[0] || "Edit";
  return patches.length === 1 ? name : `${name}, ${patches.length} photos`;
}

export function metadataLabel(patch: MetadataPatch, count: number): string {
  const verb = patch.flag === "pick" ? "Pick" : patch.flag === "reject" ? "Reject" : patch.flag === null ? "Unflag" : "Rate";
  return plural(verb, count);
}
