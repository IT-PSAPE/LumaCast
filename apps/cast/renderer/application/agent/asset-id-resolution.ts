// Agent-facing media references are stable asset ids; the RPC contract speaks
// `src`.
//
// An agent never sees a `cast-media:` token — those are opaque, minted by main,
// and meaningless as model context. The agent-facing schemas therefore expose
// `assetId` wherever the wire contract carries `src` on an image/video element
// payload or an image/video background. This walk closes that gap on the way
// in: the renderer's snapshot already holds the masked token main expects back,
// so resolving here needs no extra round trip.
//
// It is a pure function over plain data — no contexts, no IPC — so the
// dispatcher can apply it to every main-site action's params uniformly rather
// than remembering which shapes nest a media reference.
//
// `elementsForAgent` and `backgroundForAgent` are the way out: a design in the
// shape its update takes, so that an agent can send back what it read with only its change.
import { readVisualPayload, type GroupElementPayload, type ImageElementPayload, type SlideBackground, type SlideElement, type VideoElementPayload } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { AppSnapshot } from '@lumacast/protocol';

type MediaLink = Pick<ImageElementPayload, 'src' | 'mediaAssetId'>;
type MediaLookup = (assetId: Id) => string | MediaLink | null;

/** Thrown when a referenced asset is not in the current snapshot. Reported as a failure naming the id. */
export class UnknownMediaAssetError extends Error {
  readonly assetId: string;

  constructor(assetId: string) {
    super(`Unknown media asset: ${assetId}`);
    this.name = 'UnknownMediaAssetError';
    this.assetId = assetId;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep-copies `value`, replacing `{ type: 'image' | 'video', assetId }` with
 * `{ type, src, mediaAssetId }` wherever the object carries no `src` of its own (the
 * agent-facing background/media-layer shape), and replacing
 * `{ type: 'image' | 'video', payload: { assetId } }` with
 * `{ type, payload: { src, mediaAssetId } }` wherever `payload` itself carries no `src`
 * (the agent-facing element shape, e.g. `AgentElementCreateInput` /
 * `AgentSlideElement`, where `assetId` lives one level down from the sibling
 * `type` field). An object that already has a `src` in the relevant place is
 * left alone, so a caller that speaks the wire contract directly still works.
 *
 * `srcForAssetId` returns the source, or the whole link where the id only
 * stands for one, and `null` for an id the snapshot does not know, which raises `UnknownMediaAssetError` rather than silently dropping the reference
 * and writing a media element that points at nothing.
 */
export function resolveAssetIdReferences<T>(value: T, srcForAssetId: MediaLookup): T {
  return walk(value, srcForAssetId) as T;
}

function resolveAssetId(assetId: Id, srcForAssetId: MediaLookup): MediaLink {
  const found = srcForAssetId(assetId);
  if (found === null) throw new UnknownMediaAssetError(assetId);
  return typeof found === 'string' ? { src: found, mediaAssetId: assetId } : found;
}

function walk(value: unknown, srcForAssetId: MediaLookup): unknown {
  if (Array.isArray(value)) return value.map((entry) => walk(entry, srcForAssetId));
  if (!isRecord(value)) return value;

  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) next[key] = walk(entry, srcForAssetId);

  const isMediaReference = next.type === 'image' || next.type === 'video';
  if (isMediaReference && typeof next.assetId === 'string' && next.src === undefined) {
    Object.assign(next, resolveAssetId(next.assetId as Id, srcForAssetId));
    delete next.assetId;
  }
  const payload = next.payload;
  // Element updates carry the element id and payload without a type.
  const isElementUpdate = next.type === undefined && typeof next.id === 'string';
  if ((isMediaReference || isElementUpdate) && isRecord(payload) && typeof payload.assetId === 'string' && payload.src === undefined) {
    const { assetId, ...rest } = payload;
    next.payload = { ...rest, ...resolveAssetId(assetId as Id, srcForAssetId) };
  }
  return next;
}

// ─── Media that is no longer in the library ─────────────────────────

// A design keeps showing a file after its library entry is deleted, but has no
// asset id left to name it by. The element (or theme) that shows it does.
const GONE = 'gone:';

type Designs = Pick<AppSnapshot, 'overlays' | 'stages' | 'presentationThemes' | 'lyricThemes' | 'overlayThemes'>;

function linkOf(elements: readonly SlideElement[], ownerId: Id): MediaLink | null {
  for (const { id, type, payload } of elements) {
    const link = type === 'group' ? linkOf((payload as GroupElementPayload).children, ownerId)
      : id === ownerId && (type === 'image' || type === 'video') ? payload as ImageElementPayload | VideoElementPayload : null;
    if (link) return { src: link.src, mediaAssetId: link.mediaAssetId ?? null };
  }
  return null;
}

/** What an agent's media id stands for in this project. */
export function findMedia(snapshot: Pick<AppSnapshot, 'mediaAssets'> & Designs, assetId: Id): string | MediaLink | null {
  if (!assetId.startsWith(GONE)) return snapshot.mediaAssets.find(({ id }) => id === assetId)?.src ?? null;
  const ownerId = assetId.slice(GONE.length), { overlays, stages, presentationThemes, lyricThemes, overlayThemes } = snapshot;
  for (const { id, background, elements } of [...presentationThemes, ...lyricThemes, ...overlayThemes, ...overlays, ...stages]) {
    if (id === ownerId && (background?.type === 'image' || background?.type === 'video')) return { src: background.src, mediaAssetId: background.mediaAssetId ?? null };
    const link = linkOf(elements, ownerId);
    if (link) return link;
  }
  return null;
}

// ─── The way out ────────────────────────────────────────────────────

/** Asset ids by themselves and by source. */
export interface AssetIds { known: ReadonlySet<Id>; bySource: ReadonlyMap<string, Id> }

function withAssetId<T extends MediaLink>({ src, mediaAssetId, ...rest }: T, ownerId: Id, { known, bySource }: AssetIds): object {
  const assetId = mediaAssetId ? (known.has(mediaAssetId) ? mediaAssetId : undefined) : bySource.get(src);
  return { ...rest, assetId: assetId ?? `${GONE}${ownerId}` };
}

function elementForAgent(element: SlideElement, assetIds: AssetIds): object {
  const { id, type, payload } = element;
  if (type === 'group') return { ...element, payload: { ...payload, children: (payload as GroupElementPayload).children.map((child) => elementForAgent(child, assetIds)) } };
  if (type === 'image' || type === 'video') return { ...element, payload: withAssetId(payload as ImageElementPayload | VideoElementPayload, id, assetIds) };
  if (type !== 'shape') return element;
  // Older shapes were saved without a border, which an update asks for.
  const { fillColor, strokeColor: borderColor, strokeWidth: borderWidth, borderRadius } = readVisualPayload(type, payload);
  return { ...element, payload: { fillColor, borderColor, borderWidth, borderRadius, ...payload } };
}

export function elementsForAgent(elements: readonly SlideElement[], assetIds: AssetIds): object[] {
  return elements.map((element) => elementForAgent(element, assetIds));
}

export function backgroundForAgent(background: SlideBackground | null | undefined, ownerId: Id, assetIds: AssetIds): object | null {
  return background?.type === 'image' || background?.type === 'video' ? withAssetId(background, ownerId, assetIds) : background ?? null;
}
