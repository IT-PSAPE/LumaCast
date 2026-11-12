// Shared schema helpers and enum-backed primitives for the action schemas.

import type { Id } from '@lumacast/kernel';
import type { ItemRef, ItemType, ThemeOwnerType, MediaAssetType } from '@lumacast/composition';
import { s } from './schema';
import type { Schema, JsonSchema } from './schema';


// ---------------------------------------------------------------------------
// `asObjectSchema`: every action's top-level params schema must itself report
// `type: 'object'` (the shape every tool-calling provider — and this
// package's own completeness test — expects at the root), but a handful of
// actions (`element.create`) are naturally a discriminated union at the top
// level (the payload shape depends on the sibling `type` field). Wrapping
// re-presents such a schema's JSON Schema as a plain object schema (merging
// every branch's properties for documentation purposes, keeping the real
// `oneOf`/`anyOf` alongside it for the branch-exact constraint) while
// decoding is untouched — it delegates straight to `inner`.
// ---------------------------------------------------------------------------
export function asObjectSchema<T>(inner: Schema<T>, description?: string): Schema<T> {
  return {
    decode: (value, context) => inner.decode(value, context),
    toJsonSchema: (): JsonSchema => {
      const innerJson = inner.toJsonSchema();
      const branches = (innerJson.oneOf ?? innerJson.anyOf) as JsonSchema[] | undefined;
      const properties: Record<string, JsonSchema> = {};
      for (const branch of branches ?? []) {
        const branchProps = (branch.properties as Record<string, JsonSchema> | undefined) ?? {};
        for (const [key, propSchema] of Object.entries(branchProps)) {
          if (!(key in properties)) properties[key] = propSchema;
        }
      }
      const json: JsonSchema = { type: 'object', properties, additionalProperties: false };
      if (branches) json.oneOf = branches;
      if (description !== undefined) json.description = description;
      return json;
    },
    describe: (nextDescription: string) => asObjectSchema(inner, nextDescription),
  };
}

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

export const idSchema: Schema<Id> = s.string();
export const emptyParamsSchema = s.object({});

export const ITEM_TYPE_VALUES = ['presentation', 'lyric'] as const satisfies readonly ItemType[];
export const itemTypeSchema = s.enum(ITEM_TYPE_VALUES);

const THEME_OWNER_TYPE_VALUES = ['presentation', 'lyric', 'overlay'] as const satisfies readonly ThemeOwnerType[];
export const themeOwnerTypeSchema = s.enum(THEME_OWNER_TYPE_VALUES);

const MEDIA_ASSET_TYPE_VALUES = ['image', 'video', 'audio'] as const satisfies readonly MediaAssetType[];
export const mediaAssetTypeSchema = s.enum(MEDIA_ASSET_TYPE_VALUES);

export const MOVE_DIRECTION_VALUES = ['up', 'down'] as const;

export const itemRefSchema = s.object({
  type: itemTypeSchema,
  id: idSchema.describe("The item's own id, not a slide or theme id"),
}) satisfies Schema<ItemRef>;