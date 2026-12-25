import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { curvesSchema, maskAdjustmentsSchema, maskSchema, mirrorPatch, patchSchema, turnPatch, type Recipe, type Spot } from '@lumacast/photo-model';

// The edit an assistant writes. The same fields as the app's own, with the
// parts that need bookkeeping (ids, defaults, which way a turn goes) filled in.

const id = z.string().min(1).max(64).default(() => randomUUID().slice(0, 8));
const share = z.number().min(0).max(1);
const shape = patchSchema.shape;

const mask = z.object({
  id,
  name: z.string().min(1).max(80).default('Mask'),
  enabled: z.boolean().default(true),
  invert: z.boolean().default(false),
  parts: maskSchema.shape.parts,
  adjustments: maskAdjustmentsSchema.partial(),
}).strict();
const curves = z.object(Object.fromEntries(Object.entries(curvesSchema.shape).map(([key, curve]) => [key, curve.default(null)])) as {
  [K in keyof typeof curvesSchema.shape]: z.ZodDefault<(typeof curvesSchema.shape)[K]>;
}).strict();

const { rotation: _rotation, flipX: _flipX, flipY: _flipY, lensProfile: _lens, spots: _spots, ...plain } = shape;
export const agentPatchSchema = z.object({
  ...plain,
  curves: curves.nullable().optional(),
  masks: z.array(mask).max(32).optional().describe('Replaces all masks. Places are 0..1 on the whole uncropped photo.'),
}).strict();

export const agentEditSchema = z.object({
  photos: z.array(z.string()).min(1).max(1000),
  reset: z.boolean().optional().describe('Start again from how the photo arrived, before the rest of this edit'),
  patch: agentPatchSchema.optional().describe('Only the fields to change; values replace what is there'),
  turn: z.enum(['left', 'right']).optional(),
  mirror: z.enum(['horizontal', 'vertical']).optional(),
  heal: z.array(z.object({ x: share, y: share, radius: z.number().min(0.002).max(0.2) }).strict()).max(50).optional()
    .describe('Blemishes to remove, on the whole uncropped photo; radius as a share of the longer side. Added to those already there.'),
  removeHeals: z.boolean().optional(),
  lens: z.string().nullable().optional().describe('A lens id from suggest, or null for no lens correction'),
}).strict();
export type AgentEdit = z.output<typeof agentEditSchema>;

/** The changed fields of one photo's recipe. Turning comes first, so a crop in the same edit is meant for the turned picture. */
export function toPatch(edit: AgentEdit, recipe: Recipe): Partial<Recipe> {
  const patch: Partial<Recipe> = {};
  const now = () => ({ ...recipe, ...patch });
  if (edit.turn) Object.assign(patch, turnPatch(now(), edit.turn === 'right' ? 1 : -1));
  if (edit.mirror) Object.assign(patch, mirrorPatch(now(), edit.mirror === 'horizontal' ? 'x' : 'y'));
  Object.assign(patch, edit.patch);
  if (edit.patch?.masks) patch.masks = edit.patch.masks.map((one) => ({ ...one, adjustments: maskAdjustmentsSchema.parse(one.adjustments) }));
  if (edit.heal || edit.removeHeals) {
    const added = (edit.heal ?? []).map(({ x, y, radius }): Spot => ({ id: randomUUID().slice(0, 8), mode: 'heal', points: [[x, y]], radius, feather: 50, opacity: 100, source: null }));
    patch.spots = [...(edit.removeHeals ? [] : recipe.spots), ...added];
  }
  return patch;
}
