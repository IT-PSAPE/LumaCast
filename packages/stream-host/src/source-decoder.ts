import { createDefaultTextStyle, defaultAudioMonitoring, normalizeAudioTracks, type AudioMonitoring, type CameraFrameRatePreset, type CameraResolutionPreset, type CaptureCursorMode, type ChromaKeyFilter, type SourceCrop, type StreamSource, type StreamTextStyle, MAX_SOURCE_COORDINATE, MAX_SOURCE_GROUP_DEPTH, MAX_SOURCE_TEXT_LENGTH, normalizeSourceRotation, isValidDesktopCaptureTarget, isCaptureResource } from '@lumacast/stream-model';
import { CAMERA_FRAME_RATES, CAMERA_RESOLUTIONS, CAPTURE_CURSOR_MODES, COLLECTION_ID_PATTERN, MEDIA_EXTENSIONS, MEDIA_KINDS, PLAYBACK_RESTART_SOURCE_KINDS, SOURCE_KINDS, finiteNumber, isAbsoluteApplicationPath, isAudioTrackList, isRecord } from './project-validation';

export function decodeSlideImages(value: unknown): NonNullable<StreamSource['slideshowImages']> {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100
    || value.some((item) => !isRecord(item) || typeof item.assetId !== 'string'
      || !COLLECTION_ID_PATTERN.test(item.assetId) || typeof item.assetExtension !== 'string'
      || !MEDIA_EXTENSIONS.image.includes(item.assetExtension) || typeof item.name !== 'string' || item.name.length < 1 || item.name.length > 120)) {
    throw new Error('Project contains invalid slide images.');
  }
  return value.map((item) => ({ assetId: item.assetId, assetExtension: item.assetExtension, name: item.name }));
}

class SourceDecodeError extends Error {}

/** Includes the offending source in validation errors, including sources inside groups. */
export function decodeSource(value: unknown, groupDepth = 0): StreamSource {
  try {
    return decodeSourceValue(value, groupDepth);
  } catch (error) {
    if (error instanceof SourceDecodeError || !(error instanceof Error) || !isRecord(value)) throw error;
    const name = typeof value.name === 'string' && value.name ? value.name.slice(0, 120)
      : typeof value.id === 'string' ? value.id.slice(0, 128) : null;
    if (!name) throw error;
    throw new SourceDecodeError(`${error.message} Source “${name}”.`, { cause: error });
  }
}

function decodeSourceValue(value: unknown, groupDepth: number): StreamSource {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length > 128 || typeof value.name !== 'string' || value.name.length > 120) {
    throw new Error('Project contains an invalid source.');
  }
  if (typeof value.kind !== 'string' || !SOURCE_KINDS.has(value.kind)) throw new Error('Project contains an unsupported source type.');
  if (value.kind === 'group' && groupDepth >= MAX_SOURCE_GROUP_DEPTH) throw new Error('Source groups exceed the maximum nesting depth.');
  if (typeof value.visible !== 'boolean' || typeof value.muted !== 'boolean' || !finiteNumber(value.volume, 0, 2)) {
    throw new Error('Project contains invalid source audio or visibility settings.');
  }
  if (value.locked !== undefined && typeof value.locked !== 'boolean') throw new Error('Project contains invalid source lock settings.');
  if (value.balance !== undefined && !finiteNumber(value.balance, -1, 1)) throw new Error('Project contains invalid source audio balance.');
  if (!isRecord(value.transform) || !finiteNumber(value.transform.x, -MAX_SOURCE_COORDINATE, MAX_SOURCE_COORDINATE) || !finiteNumber(value.transform.y, -MAX_SOURCE_COORDINATE, MAX_SOURCE_COORDINATE)
    || !finiteNumber(value.transform.width, 1, 32768) || !finiteNumber(value.transform.height, 1, 32768)
    || (value.transform.rotation !== undefined
      && (!finiteNumber(value.transform.rotation, -180, 180) || value.transform.rotation === 180))) {
    throw new Error('Project contains an invalid source transform.');
  }
  let crop: SourceCrop | undefined;
  if (value.crop !== undefined) {
    const cropValue = value.crop;
    if (!isRecord(cropValue)) throw new Error('Project contains invalid source crop settings.');
    const edges = ['top', 'right', 'bottom', 'left'] as const;
    if (edges.some((edge) => !Number.isInteger(cropValue[edge]) || !finiteNumber(cropValue[edge], 0, 16384))) {
      throw new Error('Project contains invalid source crop settings.');
    }
    crop = { top: cropValue.top as number, right: cropValue.right as number, bottom: cropValue.bottom as number, left: cropValue.left as number };
  }
  if (value.captureId !== undefined && (typeof value.captureId !== 'string' || value.captureId.length > 512)) throw new Error('Project contains an invalid capture source.');
  if (value.captureResourceId !== undefined && (!isCaptureResource(value.kind as StreamSource['kind'])
    || typeof value.captureResourceId !== 'string' || value.captureResourceId.length > 128)) {
    throw new Error('Project contains an invalid shared capture resource.');
  }
  let captureTarget: StreamSource['captureTarget'];
  if (value.captureBindingId !== undefined && ((value.kind !== 'display' && value.kind !== 'window')
    || typeof value.captureBindingId !== 'string' || !COLLECTION_ID_PATTERN.test(value.captureBindingId))) {
    throw new Error('Project contains an invalid capture binding.');
  }
  if (value.captureTarget !== undefined) {
    const target = value.captureTarget;
    if ((value.kind !== 'display' && value.kind !== 'window') || !isValidDesktopCaptureTarget(target)
      || target.kind !== (value.kind === 'display' ? 'screen' : 'window')) {
      throw new Error('Project contains an invalid saved capture target.');
    }
    captureTarget = {
      kind: target.kind,
      name: target.name,
      ...(typeof target.displayId === 'string' ? { displayId: target.displayId } : {}),
      ...(typeof target.appIconHash === 'string' ? { appIconHash: target.appIconHash } : {}),
    };
  }
  if (value.captureAudioMode !== undefined && ((value.kind !== 'display' && value.kind !== 'window')
    || (value.captureAudioMode !== 'system' && value.captureAudioMode !== 'application'))) {
    throw new Error('Project contains invalid desktop capture audio settings.');
  }
  if (value.captureAudioApplicationPath !== undefined && ((value.kind !== 'display' && value.kind !== 'window')
    || value.captureAudioMode !== 'application' || typeof value.captureAudioApplicationPath !== 'string'
    || value.captureAudioApplicationPath.length < 1 || value.captureAudioApplicationPath.length > 32768
    || !isAbsoluteApplicationPath(value.captureAudioApplicationPath))) {
    throw new Error('Project contains an invalid capture audio application.');
  }
  if (value.captureAudioMode === 'application' && typeof value.captureAudioApplicationPath !== 'string') {
    throw new Error('Project contains an incomplete capture audio application.');
  }
  if (value.applicationPath !== undefined && (value.kind !== 'application-audio' || typeof value.applicationPath !== 'string'
    || value.applicationPath.length > 32768 || !isAbsoluteApplicationPath(value.applicationPath))) throw new Error('Project contains an invalid application audio source.');
  if (value.kind === 'application-audio' && (typeof value.applicationPath !== 'string' || value.applicationPath.length === 0)) {
    throw new Error('Project contains an incomplete application audio source.');
  }
  if (value.cursorMode !== undefined && (!CAPTURE_CURSOR_MODES.has(value.cursorMode as CaptureCursorMode)
    || (value.kind !== 'display' && value.kind !== 'window'))) throw new Error('Project contains invalid cursor capture settings.');
  if (value.deviceId !== undefined && (typeof value.deviceId !== 'string' || value.deviceId.length > 512)) throw new Error('Project contains an invalid media device.');
  if (value.captureAudioEnabled !== undefined && (typeof value.captureAudioEnabled !== 'boolean'
    || (value.kind !== 'display' && value.kind !== 'window' && value.kind !== 'camera' && value.kind !== 'ndi' && value.kind !== 'host-feed'))) {
    throw new Error('Project contains invalid capture audio settings.');
  }
  if (value.audioDeviceId !== undefined && (value.kind !== 'camera' || typeof value.audioDeviceId !== 'string'
    || value.audioDeviceId.length === 0 || value.audioDeviceId === 'default' || value.audioDeviceId.length > 512)) {
    throw new Error('Project contains an invalid camera audio device.');
  }
  if (value.cameraResolution !== undefined && (value.kind !== 'camera' || typeof value.cameraResolution !== 'string' || !CAMERA_RESOLUTIONS.has(value.cameraResolution))) {
    throw new Error('Project contains invalid camera resolution settings.');
  }
  if (value.cameraFrameRate !== undefined && (value.kind !== 'camera' || !Number.isInteger(value.cameraFrameRate)
    || !CAMERA_FRAME_RATES.has(value.cameraFrameRate as number))) throw new Error('Project contains invalid camera frame-rate settings.');
  if (value.url !== undefined && (typeof value.url !== 'string' || value.url.length > 2048 || /[\u0000-\u001f\u007f]/.test(value.url))) {
    throw new Error('Project contains an invalid browser source URL.');
  }
  if (value.assetId !== undefined && (typeof value.assetId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.assetId))) throw new Error('Project contains an invalid imported asset.');
  if (value.assetExtension !== undefined && (typeof value.assetExtension !== 'string' || !/^(png|jpg|jpeg|bmp|gif|webp|mp4|m4v|mov|webm|mkv|avi|mp3|wav|ogg|flac|m4a|aac|opus)$/.test(value.assetExtension))) throw new Error('Project contains an invalid asset extension.');
  if (value.mediaKind !== undefined && (typeof value.mediaKind !== 'string' || !MEDIA_KINDS.has(value.mediaKind))) throw new Error('Project contains an invalid media type.');
  if (value.loop !== undefined && typeof value.loop !== 'boolean') throw new Error('Project contains an invalid media loop setting.');
  if (value.restartPlaybackWhenActive !== undefined && (!PLAYBACK_RESTART_SOURCE_KINDS.has(value.kind)
    || typeof value.restartPlaybackWhenActive !== 'boolean')) {
    throw new Error('Project contains an invalid playback restart setting.');
  }
  if (value.showNothingWhenPlaybackEnds !== undefined && ((value.kind !== 'media' && value.kind !== 'online-video') || typeof value.showNothingWhenPlaybackEnds !== 'boolean')) {
    throw new Error('Project contains an invalid media end-frame setting.');
  }
  let slideshowImages: StreamSource['slideshowImages'];
  if (value.slideshowImages !== undefined) {
    if (value.kind !== 'slideshow') throw new Error('Project contains invalid image slideshow settings.');
    slideshowImages = decodeSlideImages(value.slideshowImages);
  }
  let presentationSlides: StreamSource['presentationSlides'];
  if (value.presentationSlides !== undefined) {
    if (value.kind !== 'presentation') throw new Error('Project contains invalid presentation settings.');
    presentationSlides = decodeSlideImages(value.presentationSlides);
  }
  const slideCount = slideshowImages?.length ?? presentationSlides?.length;
  if (value.slideIndex !== undefined && (!Number.isInteger(value.slideIndex) || !finiteNumber(value.slideIndex, 0, (slideCount ?? 0) - 1))) {
    throw new Error('Project contains an invalid slide position.');
  }
  if (value.slideshowAutoAdvance !== undefined && (value.kind !== 'slideshow' || typeof value.slideshowAutoAdvance !== 'boolean')) {
    throw new Error('Project contains invalid slideshow playback settings.');
  }
  if (value.slideshowPlaybackId !== undefined && (value.kind !== 'slideshow' || typeof value.slideshowPlaybackId !== 'string' || !COLLECTION_ID_PATTERN.test(value.slideshowPlaybackId))) {
    throw new Error('Project contains invalid slideshow playback settings.');
  }
  if (value.slideshowIntervalSeconds !== undefined && (value.kind !== 'slideshow' || !finiteNumber(value.slideshowIntervalSeconds, 1, 600))) {
    throw new Error('Project contains invalid image slideshow settings.');
  }
  if (value.slideshowLoop !== undefined && (value.kind !== 'slideshow' || typeof value.slideshowLoop !== 'boolean')) {
    throw new Error('Project contains invalid image slideshow settings.');
  }
  if (value.browserAudioEnabled !== undefined && typeof value.browserAudioEnabled !== 'boolean') throw new Error('Project contains invalid browser audio settings.');
  const assetExtension = typeof value.assetExtension === 'string' ? value.assetExtension : '';
  const mediaKindExtensions = typeof value.mediaKind === 'string' ? MEDIA_EXTENSIONS[value.mediaKind] : undefined;
  const incompleteImage = value.kind === 'image' && (value.mediaKind !== 'image' || typeof value.assetId !== 'string'
    || typeof value.assetExtension !== 'string' || !MEDIA_EXTENSIONS.image.includes(assetExtension));
  const incompleteMedia = value.kind === 'media' && ((value.mediaKind !== 'video' && value.mediaKind !== 'audio')
    || typeof value.assetId !== 'string' || typeof value.assetExtension !== 'string' || !mediaKindExtensions?.includes(assetExtension));
  const pageSource = value.kind === 'browser' || value.kind === 'online-video';
  let incompletePage = pageSource;
  if (pageSource && typeof value.url === 'string') {
    try {
      const url = new URL(value.url);
      incompletePage = (url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || Boolean(url.username || url.password);
    } catch { incompletePage = true; }
  }
  const incompleteSlideshow = value.kind === 'slideshow' && !slideshowImages;
  if (incompleteImage || incompleteMedia || incompleteSlideshow || (value.kind === 'presentation' && !presentationSlides) || incompletePage || (!pageSource && value.url !== undefined)) {
    throw new Error('Project contains an incomplete or invalid source.');
  }
  if (value.text !== undefined && (typeof value.text !== 'string' || value.text.length > MAX_SOURCE_TEXT_LENGTH)) throw new Error('Project contains invalid text.');
  if (value.color !== undefined && (typeof value.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.color))) throw new Error('Project contains an invalid color.');
  let textStyle: StreamTextStyle | undefined;
  if (value.textStyle !== undefined) {
    const style = value.textStyle;
    if (value.kind !== 'text' || !isRecord(style) || typeof style.fontFamily !== 'string'
      || style.fontFamily.trim().length < 1 || style.fontFamily.length > 120 || /[\u0000-\u001f\u007f]/.test(style.fontFamily)
      || !finiteNumber(style.fontSize, 1, 512) || typeof style.bold !== 'boolean' || typeof style.italic !== 'boolean'
      || !['left', 'center', 'right'].includes(String(style.horizontalAlignment))
      || !['top', 'center', 'bottom'].includes(String(style.verticalAlignment))
      || !isRecord(style.outline) || typeof style.outline.enabled !== 'boolean'
      || typeof style.outline.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(style.outline.color)
      || !finiteNumber(style.outline.width, 0, 32)
      || !isRecord(style.shadow) || typeof style.shadow.enabled !== 'boolean'
      || typeof style.shadow.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(style.shadow.color)
      || !finiteNumber(style.shadow.blur, 0, 100) || !finiteNumber(style.shadow.offsetX, -128, 128)
      || !finiteNumber(style.shadow.offsetY, -128, 128)
      || !isRecord(style.background) || typeof style.background.color !== 'string'
      || !/^#[0-9a-fA-F]{6}$/.test(style.background.color) || !finiteNumber(style.background.opacity, 0, 1)) {
      throw new Error('Project contains invalid text settings.');
    }
    textStyle = {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      bold: style.bold,
      italic: style.italic,
      horizontalAlignment: style.horizontalAlignment as StreamTextStyle['horizontalAlignment'],
      verticalAlignment: style.verticalAlignment as StreamTextStyle['verticalAlignment'],
      outline: { enabled: style.outline.enabled, color: style.outline.color, width: style.outline.width },
      shadow: { enabled: style.shadow.enabled, color: style.shadow.color, blur: style.shadow.blur, offsetX: style.shadow.offsetX, offsetY: style.shadow.offsetY },
      background: { color: style.background.color, opacity: style.background.opacity },
    };
  } else if (value.kind === 'text') {
    textStyle = createDefaultTextStyle();
  }
  let filters: StreamSource['filters'];
  if (value.filters !== undefined) {
    if (!isRecord(value.filters)) throw new Error('Project contains invalid source filters.');
    const defaults = { brightness: 100, contrast: 100, saturation: 100, opacity: 100, blur: 0 };
    const ranges = { brightness: [0, 200], contrast: [0, 200], saturation: [0, 200], opacity: [0, 100], blur: [0, 20] } as const;
    const decoded = { ...defaults };
    for (const key of Object.keys(ranges) as Array<keyof typeof ranges>) {
      const candidate = value.filters[key];
      const [minimum, maximum] = ranges[key];
      if (candidate !== undefined && !finiteNumber(candidate, minimum, maximum)) throw new Error('Project contains invalid source filters.');
      if (typeof candidate === 'number') decoded[key] = candidate;
    }
    filters = decoded;
  }
  let chromaKey: ChromaKeyFilter | undefined;
  if (value.chromaKey !== undefined) {
    if (!isRecord(value.chromaKey)
      || typeof value.chromaKey.enabled !== 'boolean'
      || typeof value.chromaKey.keyColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.chromaKey.keyColor)
      || !finiteNumber(value.chromaKey.similarity, 0, 100)
      || !finiteNumber(value.chromaKey.smoothness, 0, 100)) {
      throw new Error('Project contains invalid chroma key settings.');
    }
    chromaKey = {
      enabled: value.chromaKey.enabled,
      keyColor: value.chromaKey.keyColor,
      similarity: value.chromaKey.similarity,
      smoothness: value.chromaKey.smoothness,
    };
  }
  let audioFilters: StreamSource['audioFilters'];
  if (value.audioFilters !== undefined) {
    if (!isRecord(value.audioFilters)) throw new Error('Project contains invalid audio filters.');
    const compressor = value.audioFilters.compressor;
    const threshold = value.audioFilters.compressorThresholdDb;
    const ratio = value.audioFilters.compressorRatio;
    const limiter = value.audioFilters.limiter;
    const noiseGate = value.audioFilters.noiseGate;
    const noiseSuppression = value.audioFilters.noiseSuppression;
    const gateOpenThreshold = value.audioFilters.noiseGateOpenThresholdDb;
    const gateCloseThreshold = value.audioFilters.noiseGateCloseThresholdDb;
    const gateAttack = value.audioFilters.noiseGateAttackMs;
    const gateHold = value.audioFilters.noiseGateHoldMs;
    const gateRelease = value.audioFilters.noiseGateReleaseMs;
    const expander = value.audioFilters.expander;
    const expanderThreshold = value.audioFilters.expanderThresholdDb;
    const expanderRatio = value.audioFilters.expanderRatio;
    const expanderAttack = value.audioFilters.expanderAttackMs;
    const expanderRelease = value.audioFilters.expanderReleaseMs;
    const gainDb = value.audioFilters.gainDb;
    if ((compressor !== undefined && typeof compressor !== 'boolean')
      || (limiter !== undefined && typeof limiter !== 'boolean')
      || (noiseGate !== undefined && typeof noiseGate !== 'boolean')
      || (noiseSuppression !== undefined && typeof noiseSuppression !== 'boolean')
      || (expander !== undefined && typeof expander !== 'boolean')
      || (gainDb !== undefined && !finiteNumber(gainDb, -30, 30))
      || (threshold !== undefined && !finiteNumber(threshold, -60, 0))
      || (ratio !== undefined && !finiteNumber(ratio, 1, 20))
      || (gateOpenThreshold !== undefined && !finiteNumber(gateOpenThreshold, -80, 0))
      || (gateCloseThreshold !== undefined && !finiteNumber(gateCloseThreshold, -80, 0))
      || (typeof gateOpenThreshold === 'number' && typeof gateCloseThreshold === 'number' && gateCloseThreshold > gateOpenThreshold)
      || (gateAttack !== undefined && !finiteNumber(gateAttack, 1, 1000))
      || (gateHold !== undefined && !finiteNumber(gateHold, 0, 2000))
      || (gateRelease !== undefined && !finiteNumber(gateRelease, 10, 2000))
      || (expanderThreshold !== undefined && !finiteNumber(expanderThreshold, -80, 0))
      || (expanderRatio !== undefined && !finiteNumber(expanderRatio, 1, 10))
      || (expanderAttack !== undefined && !finiteNumber(expanderAttack, 1, 1000))
      || (expanderRelease !== undefined && !finiteNumber(expanderRelease, 10, 2000))) {
      throw new Error('Project contains invalid audio filters.');
    }
    audioFilters = {
      gainDb: typeof gainDb === 'number' ? gainDb : 0,
      noiseSuppression: noiseSuppression === true,
      noiseGate: noiseGate === true,
      noiseGateOpenThresholdDb: typeof gateOpenThreshold === 'number' ? gateOpenThreshold : -26,
      noiseGateCloseThresholdDb: typeof gateCloseThreshold === 'number' ? gateCloseThreshold : -32,
      noiseGateAttackMs: typeof gateAttack === 'number' ? gateAttack : 10,
      noiseGateHoldMs: typeof gateHold === 'number' ? gateHold : 150,
      noiseGateReleaseMs: typeof gateRelease === 'number' ? gateRelease : 250,
      expander: expander === true,
      expanderThresholdDb: typeof expanderThreshold === 'number' ? expanderThreshold : -40,
      expanderRatio: typeof expanderRatio === 'number' ? expanderRatio : 2,
      expanderAttackMs: typeof expanderAttack === 'number' ? expanderAttack : 10,
      expanderReleaseMs: typeof expanderRelease === 'number' ? expanderRelease : 150,
      compressor: compressor === true,
      compressorThresholdDb: typeof threshold === 'number' ? threshold : -18,
      compressorRatio: typeof ratio === 'number' ? ratio : 4,
      limiter: limiter === true,
    };
  }
  if (value.audioMonitoring !== undefined && !['off', 'monitor-only', 'monitor-and-output'].includes(String(value.audioMonitoring))) {
    throw new Error('Project contains invalid audio monitoring settings.');
  }
  if (value.audioTracks !== undefined && !isAudioTrackList(value.audioTracks)) throw new Error('Project contains invalid audio track routing.');
  if (value.kind === 'ndi' && (typeof value.ndiSourceName !== 'string' || !value.ndiSourceName.trim()
    || value.ndiSourceName.length > 1024 || /[\u0000-\u001f\u007f]/.test(value.ndiSourceName)
    || (value.ndiUrlAddress !== undefined && (typeof value.ndiUrlAddress !== 'string'
      || value.ndiUrlAddress.length > 2048 || /[\u0000-\u001f\u007f]/.test(value.ndiUrlAddress))))) {
    throw new Error('Project contains an invalid NDI source.');
  }
  if (value.kind === 'host-feed' && (typeof value.hostFeedId !== 'string' || !value.hostFeedId || value.hostFeedId.length > 128)) {
    throw new Error('Project contains an invalid output source.');
  }
  let children: StreamSource[] | undefined;
  if (value.kind === 'group') {
    if (!Array.isArray(value.children) || value.children.length > 10000) throw new Error('Project contains an invalid source group.');
    children = value.children.map((child) => decodeSource(child, groupDepth + 1));
  } else if (value.children !== undefined) throw new Error('Project contains invalid nested sources.');
  if (value.kind === 'scene') {
    if (typeof value.referencedSceneId !== 'string' || value.referencedSceneId.length < 1 || value.referencedSceneId.length > 128) {
      throw new Error('Project contains an invalid Scene source reference.');
    }
  } else if (value.referencedSceneId !== undefined) throw new Error('Project contains an invalid Scene source reference.');

  return {
    id: value.id,
    name: value.name,
    kind: value.kind as StreamSource['kind'],
    visible: value.visible,
    locked: value.locked === true,
    muted: value.muted,
    volume: value.volume,
    balance: typeof value.balance === 'number' ? value.balance : 0,
    transform: {
      x: value.transform.x,
      y: value.transform.y,
      width: value.transform.width,
      height: value.transform.height,
      rotation: normalizeSourceRotation(value.transform.rotation as number | undefined),
    },
    ...(crop ? { crop } : {}),
    ...(filters ? { filters } : {}),
    ...(chromaKey ? { chromaKey } : {}),
    ...(audioFilters ? { audioFilters } : {}),
    audioMonitoring: value.audioMonitoring === undefined
      ? defaultAudioMonitoring(value.kind as StreamSource['kind'], value.mediaKind as StreamSource['mediaKind'])
      : value.audioMonitoring as AudioMonitoring,
    audioTracks: value.audioTracks === undefined ? [1] : normalizeAudioTracks(value.audioTracks),
    ...(typeof value.captureId === 'string' ? { captureId: value.captureId } : {}),
    ...(typeof value.captureResourceId === 'string' ? { captureResourceId: value.captureResourceId } : {}),
    ...(captureTarget ? { captureTarget } : {}),
    ...(typeof value.captureBindingId === 'string' ? { captureBindingId: value.captureBindingId } : {}),
    ...(value.captureAudioMode === 'system' || value.captureAudioMode === 'application' ? { captureAudioMode: value.captureAudioMode } : {}),
    ...(typeof value.captureAudioApplicationPath === 'string' ? { captureAudioApplicationPath: value.captureAudioApplicationPath } : {}),
    ...(value.kind === 'ndi' ? { ndiSourceName: value.ndiSourceName as string,
      ...(typeof value.ndiUrlAddress === 'string' ? { ndiUrlAddress: value.ndiUrlAddress } : {}) } : {}),
    ...(value.kind === 'host-feed' ? { hostFeedId: value.hostFeedId as string } : {}),
    ...(value.kind === 'application-audio' && typeof value.applicationPath === 'string' ? { applicationPath: value.applicationPath } : {}),
    ...((value.kind === 'display' || value.kind === 'window') ? { cursorMode: (value.cursorMode as CaptureCursorMode | undefined) ?? 'motion' } : {}),
    ...(typeof value.deviceId === 'string' ? { deviceId: value.deviceId } : {}),
    ...(typeof value.captureAudioEnabled === 'boolean' ? { captureAudioEnabled: value.captureAudioEnabled } : {}),
    ...(typeof value.audioDeviceId === 'string' ? { audioDeviceId: value.audioDeviceId } : {}),
    ...(typeof value.cameraResolution === 'string' ? { cameraResolution: value.cameraResolution as CameraResolutionPreset } : {}),
    ...(typeof value.cameraFrameRate === 'number' ? { cameraFrameRate: value.cameraFrameRate as CameraFrameRatePreset } : {}),
    ...(typeof value.url === 'string' ? { url: value.url } : {}),
    ...(typeof value.assetId === 'string' ? { assetId: value.assetId } : {}),
    ...(typeof value.assetExtension === 'string' ? { assetExtension: value.assetExtension } : {}),
    ...(typeof value.mediaKind === 'string' ? { mediaKind: value.mediaKind as StreamSource['mediaKind'] } : {}),
    ...((value.kind === 'media' || value.kind === 'online-video') && typeof value.loop === 'boolean' ? { loop: value.loop } : {}),
    ...(typeof value.restartPlaybackWhenActive === 'boolean' ? { restartPlaybackWhenActive: value.restartPlaybackWhenActive } : {}),
    ...(typeof value.showNothingWhenPlaybackEnds === 'boolean' ? { showNothingWhenPlaybackEnds: value.showNothingWhenPlaybackEnds } : {}),
    ...(slideshowImages ? { slideshowImages } : {}),
    ...(presentationSlides ? { presentationSlides } : {}),
    ...(typeof value.slideIndex === 'number' ? { slideIndex: value.slideIndex } : {}),
    ...(typeof value.slideshowAutoAdvance === 'boolean' ? { slideshowAutoAdvance: value.slideshowAutoAdvance } : {}),
    ...(typeof value.slideshowPlaybackId === 'string' ? { slideshowPlaybackId: value.slideshowPlaybackId } : {}),
    ...(typeof value.slideshowIntervalSeconds === 'number' ? { slideshowIntervalSeconds: value.slideshowIntervalSeconds } : {}),
    ...(typeof value.slideshowLoop === 'boolean' ? { slideshowLoop: value.slideshowLoop } : {}),
    ...(typeof value.browserAudioEnabled === 'boolean' ? { browserAudioEnabled: value.browserAudioEnabled } : {}),
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...(textStyle ? { textStyle } : {}),
    ...(typeof value.color === 'string' ? { color: value.color } : {}),
    ...(children ? { children } : {}),
    ...(value.kind === 'scene' ? { referencedSceneId: value.referencedSceneId as string } : {}),
  };
}
