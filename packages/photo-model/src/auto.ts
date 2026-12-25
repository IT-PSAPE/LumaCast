import { z } from "zod";

/** Crop shapes offered by the crop tool and by Auto, as width / height. */
export const cropShapes = [
  ["original", "Original", null],
  ["1:1", "1:1", 1],
  ["5:4", "5:4", 5 / 4],
  ["4:3", "4:3", 4 / 3],
  ["3:2", "3:2", 3 / 2],
  ["16:9", "16:9", 16 / 9],
  ["2:3", "2:3", 2 / 3],
  ["4:5", "4:5", 4 / 5],
  ["9:16", "9:16", 9 / 16],
] as const;
export type CropShape = (typeof cropShapes)[number][0];
export const cropShapeSchema = z.enum(cropShapes.map(([id]) => id) as [CropShape, ...CropShape[]]);

/**
 * What Auto does to a shoot, kept with the shoot. An assistant working on the
 * shoot reads the same settings, and `notes` for what no switch can say.
 */
export const autoSettingsSchema = z
  .object({
    /** Mark sharp, well-lit photos as picks, one of each near-identical set, and blurred or badly exposed ones as rejects. The rest of a set stays unflagged: which of several good frames is best is for a person or an assistant to say. */
    pick: z.boolean().default(true),
    light: z.boolean().default(true),
    straighten: z.boolean().default(true),
    crop: z.boolean().default(false),
    cropShape: cropShapeSchema.default("original"),
    look: z.object({ id: z.string(), amount: z.number().min(0).max(100) }).strict().nullable().default(null),
    notes: z.string().max(4000).default(""),
  })
  .strict();
export type AutoSettings = z.infer<typeof autoSettingsSchema>;
export const defaultAutoSettings = (): AutoSettings => autoSettingsSchema.parse({});
