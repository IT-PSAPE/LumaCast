// What an agent can look at to check its work: slides, designs, media and the
// live output, each as a picture with the ids of what it shows. Everything here
// only reads. The pictures are drawn off screen, one at a time, so nothing on
// air is touched, and no video is opened while another one is live. What cannot be shown fails with
// the reason in words, so that the agent can ask again better.
import {
  getSlideItemRef, mediaAssetToLayerElement, overlayToLayerElements, slideElementsText,
  type GroupElementPayload, type ItemRef, type MediaAsset, type Slide, type SlideBackground, type SlideElement, type ThemeOwnerType,
} from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { RendererActionParams } from '@lumacast/protocol';
import { buildRenderScene } from '../../rendering/build-render-scene';
import { isVideoLive, readLiveView } from '../../rendering/live-view';
import { programVideo } from '../../rendering/scene-video-playback';
import { JPEG_QUALITY, renderContactSheet, renderToImage, SlideRenderError, type ContactSheetTile, type RenderedSlide } from '../../rendering/slide-render';
import { frameOf, type VideoPicture } from '../../rendering/video-pictures';
import { backgroundForAgent, elementsForAgent, type AssetIds } from './asset-id-resolution';
import type { RendererActionContexts } from './renderer-action-executors';

type Params<K extends keyof RendererActionParams> = RendererActionParams[K];
type Content = RendererActionContexts['content'];

const LARGE_WIDTH = 1280;
/** About as wide as a model sees a picture before it is made smaller. */
const SHEET_WIDTH = 1560;
const SHEET_GAP = 16;
const SHEET_TILES = 48;
const LABEL_LENGTH = 40;
/** Many videos start on black. */
const VIDEO_FRAME_SECONDS = 1;

const DRAWN_NOT_CAPTURED = 'Drawn from the live state, not captured from a screen. It cannot show that a projector or receiver shows it: read outputs for what is on and any error, and ask the person to look.';

/** Turns a `SlideRenderError` into a message clear enough to hand back as the action's `failed` error. */
async function drawn<T>(picture: Promise<T>): Promise<T> {
  try {
    return await picture;
  } catch (error) {
    const unavailable = error instanceof SlideRenderError && error.code === 'not-mounted';
    const message = unavailable ? 'Slide rendering is unavailable: no render surface is mounted.' : error instanceof Error ? error.message : String(error);
    throw new Error(message, { cause: error });
  }
}

/** Fewer, larger tiles while they fit: up to 4 stay readable side by side. */
function sheetLayout(count: number): { columns: number; thumbnailWidth: number } {
  const columns = count <= 4 ? Math.min(2, count) : count <= 9 ? 3 : count <= 20 ? 4 : 6;
  return { columns, thumbnailWidth: Math.min(LARGE_WIDTH, Math.floor((SHEET_WIDTH - (columns - 1) * SHEET_GAP) / columns)) };
}

function shortened(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= LABEL_LENGTH ? line : `${line.slice(0, LABEL_LENGTH - 1).trimEnd()}…`;
}

/** Which slide it is in words: its tag, and how its text starts. */
function slideLabel(content: Content, slide: Pick<Slide, 'id' | 'tagId'>): string {
  const tag = slide.tagId ? content.slideTagsById.get(slide.tagId)?.name : undefined;
  const text = shortened(slideElementsText(content.slideElementsBySlideId.get(slide.id) ?? []));
  return [tag, text].filter(Boolean).join(': ') || 'Blank';
}

const tenths = (value: number): number => Math.round(value * 10) / 10;

function pictureOf({ dataUrl, width, height, format }: RenderedSlide): Pick<RenderedSlide, 'dataUrl' | 'width' | 'height' | 'format'> {
  return { dataUrl, width, height, format };
}

// ─── Videos ─────────────────────────────────────────────────────────

const quoted = (names: ReadonlySet<string>): string => [...names].map((name) => `“${name}”`).join(', ');

/**
 * What stands in for videos, and the words for it. Opening one costs frames,
 * so while a video is live the library's picture is shown instead. Of what is
 * live itself (`onAir`), the frame its player shows is taken.
 */
function videoPictures({ content, playback }: RendererActionContexts, onAir = false): { videoPicture: VideoPicture; words: () => { videos?: string }; leftOut: ReadonlySet<string> } {
  const fromLibrary = new Set<string>(), leftOut = new Set<string>();
  const stage = playback.stage.currentStageId ? content.stagesById.get(playback.stage.currentStageId) : undefined;
  const isLive = () => isVideoLive() || (stage !== undefined && hasVideo(stage));
  return {
    videoPicture: (src) => {
      const frame = onAir ? frameOf(programVideo(src)) : null;
      if (frame) return frame;
      if (!onAir && !isLive()) return undefined;
      const asset = content.mediaAssets.find((entry) => entry.src === src);
      (asset?.thumbnailSrc ? fromLibrary : leftOut).add(asset?.name ?? 'A video');
      return asset?.thumbnailSrc ?? null;
    },
    words: () => {
      const sentences = [
        ...(fromLibrary.size ? [`${quoted(fromLibrary)}: the library’s picture, ${onAir ? 'not the live frame' : 'because a video or Stream is live'}.`] : []),
        ...(leftOut.size ? [`${quoted(leftOut)}: not shown. ${onAir ? 'Its live frame cannot be read.' : 'It can be looked at once the live video or Stream has ended.'}`] : []),
      ];
      return sentences.length ? { videos: sentences.join(' ') } : {};
    },
    leftOut,
  };
}

function hasVideo({ background, elements }: Pick<Design, 'background' | 'elements'>): boolean {
  const holdsVideo = ({ type, payload }: SlideElement): boolean => type === 'video' || (type === 'group' && (payload as GroupElementPayload).children.some(holdsVideo));
  return background?.type === 'video' || elements.some(holdsVideo);
}

// ─── Slides ─────────────────────────────────────────────────────────

export async function lookAtSlide(contexts: RendererActionContexts, { slideId, width, height, format = 'jpeg' }: Params<'slide.render'>): Promise<unknown> {
  const { content } = contexts, { videoPicture, words } = videoPictures(contexts);
  const picture = await drawn(renderToImage({ id: slideId, videoPicture }, { width: width ?? LARGE_WIDTH, height, format, quality: format === 'jpeg' ? JPEG_QUALITY : undefined }));
  const slide = content.liveSlidesById.get(slideId);
  return { slideId, ...(slide && { label: slideLabel(content, slide) }), ...words(), ...pictureOf(picture) };
}

function slidesToShow(content: Content, { itemRef, slideIds }: Params<'slide.renderContactSheet'>): readonly Pick<Slide, 'id' | 'tagId'>[] {
  if ((itemRef === undefined) === (slideIds === undefined)) throw new Error('Give either itemRef or slideIds.');
  if (slideIds) {
    if (slideIds.length === 0) throw new Error('slideIds must name at least one slide.');
    return slideIds.map((id) => content.liveSlidesById.get(id) ?? { id });
  }
  const item = content.resolveItemRef(itemRef);
  if (!item) throw new Error(`There is no ${itemRef!.type} with the id ${itemRef!.id}.`);
  const slides = content.slidesForItemRef(itemRef);
  if (slides.length === 0) throw new Error(`“${item.title}” has no slides yet.`);
  return slides;
}

export async function lookAtSlides(contexts: RendererActionContexts, params: Params<'slide.renderContactSheet'>, isStopped?: () => boolean): Promise<unknown> {
  const { content } = contexts, { videoPicture, words } = videoPictures(contexts);
  const slides = slidesToShow(content, params);
  const pages = Math.ceil(slides.length / SHEET_TILES);
  const page = params.page ?? 1;
  if (page > pages) throw new Error(`page must be 1 to ${pages}.`);
  const before = (page - 1) * SHEET_TILES;
  const tiles = slides.slice(before, before + SHEET_TILES).map((slide) => ({ id: slide.id, label: slideLabel(content, slide), videoPicture }));
  const layout = sheetLayout(tiles.length);
  const picture = await drawn(renderContactSheet(tiles, {
    columns: params.columns ?? layout.columns, thumbnailWidth: params.thumbnailWidth ?? layout.thumbnailWidth,
    gap: SHEET_GAP, format: 'jpeg', firstNumber: before + 1, isStopped,
  }));
  return {
    slides: tiles.map(({ id, label }, index) => ({ number: before + index + 1, slideId: id, label })),
    total: slides.length,
    ...(pages > 1 && { page, pages }),
    ...(page < pages && { more: `This is ${before + 1} to ${before + tiles.length} of ${slides.length}. Ask for page ${page + 1} to see the next ones.` }),
    ...words(),
    ...pictureOf(picture),
  };
}

// ─── Designs and media ──────────────────────────────────────────────

type PreviewItem = Params<'preview.render'>['items'][number];
interface Preview { tile: ContactSheetTile; shown: object }
interface Design { id: Id; themeType?: ThemeOwnerType; name: string; width: number; height: number; background?: SlideBackground | null; elements: SlideElement[]; drawn?: SlideElement[] }

function designOf(content: Content, { type, id }: PreviewItem): Design | null {
  if (type === 'stage') return content.stagesById.get(id) ?? null;
  if (type === 'theme') {
    for (const [themeType, themes] of [['presentation', content.presentationThemesById], ['lyric', content.lyricThemesById], ['overlay', content.overlayThemesById]] as const) {
      const theme = themes.get(id);
      if (theme) return { ...theme, themeType };
    }
    return null;
  }
  const overlay = content.overlaysById.get(id);
  return overlay ? { ...overlay, width: 1920, height: 1080, drawn: overlayToLayerElements(overlay) } : null;
}

/** Exactly what its update takes: only a theme has a background there, and names its table. */
function designForAgent({ id, background, elements, themeType }: Design, assetIds: AssetIds): object {
  return {
    ...(themeType && { themeType, background: backgroundForAgent(background, id, assetIds) }),
    elements: elementsForAgent(elements, assetIds),
  };
}

function mediaPreview({ id, name, type, duration: known, ...asset }: MediaAsset, wantedSecond: number | undefined): Preview {
  if (type === 'audio') throw new Error(`“${name}” is audio, so there is nothing to look at.`);
  const scene = buildRenderScene({ width: 1920, height: 1080 }, [mediaAssetToLayerElement({ ...asset, id, name, type, duration: known })]);
  const tile = { id, label: shortened(name), scene };
  if (type === 'image') return { tile, shown: { type: 'media', id, name, mediaType: type } };
  if (wantedSecond !== undefined && known && wantedSecond > known) throw new Error(`“${name}” is ${tenths(known)} seconds long.`);
  const shown = { type: 'media', id, name, mediaType: type, duration: known };
  // Only asked of a video that was opened: then its length is certain, and which second is shown.
  const videoTime = (_src: string, length: number) => {
    const duration = Number.isFinite(length) ? length : known;
    const second = Math.min(wantedSecond ?? VIDEO_FRAME_SECONDS, duration ? (wantedSecond === undefined ? duration / 2 : duration) : Infinity);
    Object.assign(shown, { second: tenths(second), duration: duration && tenths(duration) });
    return second;
  };
  return { tile: { ...tile, videoTime }, shown };
}

function previewOf(content: Content, item: PreviewItem, { second, includeElements }: Params<'preview.render'>, assetIds: AssetIds): Preview {
  const { type, id } = item;
  const asset = type === 'media' ? content.mediaAssetsById.get(id) : undefined;
  if (asset) return mediaPreview(asset, second);
  const design = designOf(content, item);
  if (!design) throw new Error(`There is no ${type} with the id ${id}.`);
  const { name, width, height, background, elements, drawn: drawnElements = elements } = design;
  return {
    tile: {
      id, label: shortened(name), scene: buildRenderScene({ id, width, height, background: background ?? null }, drawnElements),
      videoTime: (_src, duration) => Math.min(VIDEO_FRAME_SECONDS, duration / 2),
    },
    shown: { type, id, name, ...(includeElements && designForAgent(design, assetIds)) },
  };
}

export async function lookAtPreviews(contexts: RendererActionContexts, params: Params<'preview.render'>, isStopped?: () => boolean): Promise<unknown> {
  const { items } = params, { content } = contexts, { videoPicture, words, leftOut } = videoPictures(contexts);
  if (items.length === 0) throw new Error('items must name at least one thing.');
  if (items.length > SHEET_TILES) throw new Error(`items can hold up to ${SHEET_TILES} at a time.`);
  const assetIds = { known: new Set(content.mediaAssetsById.keys()), bySource: new Map(content.mediaAssets.map(({ src, id }) => [src, id])) };
  const previews = items.map((item) => previewOf(content, item, params, assetIds)).map(({ tile, shown }) => ({ tile: { ...tile, videoPicture }, shown }));
  if (previews.length === 1) {
    const { tile, shown } = previews[0]!;
    const picture = await drawn(renderToImage(tile, { width: LARGE_WIDTH, format: 'jpeg', quality: JPEG_QUALITY }));
    if (items[0]!.type === 'media' && leftOut.size > 0) throw new Error(words().videos);
    return { items: [shown], ...words(), ...pictureOf(picture) };
  }
  const picture = await drawn(renderContactSheet(previews.map(({ tile }) => tile), { ...sheetLayout(previews.length), gap: SHEET_GAP, format: 'jpeg', isStopped }));
  return { items: previews.map(({ shown }, index) => ({ number: index + 1, ...shown })), ...words(), ...pictureOf(picture) };
}

// ─── Live output ────────────────────────────────────────────────────

type Transport = Pick<RendererActionContexts['playback']['video'], 'getCurrentTime' | 'duration' | 'isPlaying' | 'muted' | 'volume' | 'loopEnabled'>;

function transportState(asset: MediaAsset | null, transport: Transport): object | null {
  if (!asset) return null;
  const { duration, isPlaying, muted, volume, loopEnabled } = transport;
  return { assetId: asset.id, name: asset.name, playing: isPlaying, second: tenths(transport.getCurrentTime()), duration, muted, volume, loop: loopEnabled };
}

function liveSlideState(content: Content, slide: Slide, visible: boolean): object {
  const ref: ItemRef | null = getSlideItemRef(slide);
  const slides = content.slidesForItemRef(ref);
  const index = slides.findIndex(({ id }) => id === slide.id);
  return {
    slideId: slide.id, label: slideLabel(content, slide), visible,
    item: ref && { ref, title: content.resolveItemRef(ref)?.title ?? null },
    ...(index >= 0 && { number: index + 1, of: slides.length }),
  };
}

function liveState({ content, slides: { liveSlide }, playback, automation, automationRun }: RendererActionContexts): object {
  const { layers, video, audio, stage } = playback;
  const layout = stage.currentStageId ? content.stagesById.get(stage.currentStageId) : undefined;
  return {
    slide: liveSlide ? liveSlideState(content, liveSlide, layers.contentLayerVisible) : null,
    overlays: layers.activeOverlays.map(({ overlayId, name }) => ({ overlayId, name })),
    media: layers.mediaLayerAsset && { assetId: layers.mediaLayerAsset.id, name: layers.mediaLayerAsset.name },
    video: transportState(layers.videoLayerAsset, video),
    audio: transportState(audio.currentAudioAsset, audio),
    stage: { layout: layout ? { stageId: layout.id, name: layout.name } : null, message: stage.message?.text ?? null },
    runningAutomations: automation.state.automations.filter(({ id }) => automationRun(id)?.outcome === null).map(({ id, name }) => ({ automationId: id, name })),
  };
}

export async function lookAtLive(contexts: RendererActionContexts, { screen = 'program' }: Params<'output.getLive'>): Promise<unknown> {
  const view = await readLiveView();
  if (!view) throw new Error('The live output cannot be read right now.');
  const state = liveState(contexts);
  const { scene, binding } = view[screen], { videoPicture, words } = videoPictures(contexts, true);
  const picture = await drawn(renderToImage(
    { id: screen, scene, binding, surface: screen === 'stage' ? 'stage' : 'show', videoPicture },
    { width: LARGE_WIDTH, format: 'jpeg', quality: JPEG_QUALITY },
  ));
  return { screen, how: DRAWN_NOT_CAPTURED, ...state, outputs: view.outputs, ...words(), ...pictureOf(picture) };
}

// ─── Timers ─────────────────────────────────────────────────────────

export function listTimers({ timers: { timers, runStates, readings } }: RendererActionContexts): object[] {
  return timers.map(({ createdAt: _createdAt, updatedAt: _updatedAt, ...timer }) => {
    const reading = readings[timer.id];
    return { ...timer, status: runStates[timer.id]?.status ?? 'idle', ...(reading && { shows: reading.text, seconds: reading.seconds, phase: reading.phase }) };
  });
}
