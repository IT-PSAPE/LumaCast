import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { Copy, FileAudio, FileVideo, Globe, Headphones, Image as ImageIcon, Images, Layout, MagnifyingGlass, Microphone, Monitor, MonitorPlay, PresentationChart, AppWindow, StackSimple, Webcam } from '@phosphor-icons/react';
import { Button, ContextMenu, DropdownMenu, EmptyState, Field, Label, ListRow, Modal, ScrollArea, Select, TextField, Tile, Heading, ArrowsOutCardinal, DotsThree, Plus, TextT, X } from '@lumacast/ui';
import { isPageSource, mediaAssetUrl, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { sourceIcon, supportsSourceTransform } from '../source/source-ui';
import { filterReusableSources, isSourceOfType, type AddSourceMenuActions, type AddSourceType, type ReusableSource, type ReusableSourceCategory, type SourceActions } from './sources-dock-model';
import { getSourceRuntimeId } from '../source/source-runtime';
import { currentSourceSlideIndex, slideshowImageElementKey, sourceSlideImages } from '../source/slideshow';
import { SceneThumbnail } from './scene-thumbnail';
import { DOCK_BODY_VIEWPORT } from './dock-header';

type TriggerRef = { current: HTMLButtonElement | null };

/** The Sources header's "more actions" menu: operates on the current selection. */
export function SourceActionsMenu({ open, onOpenChange, triggerRef, selectedSource, actions, onHide, onProperties, onFilters }: {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
  triggerRef: TriggerRef;
  selectedSource: StreamSource | null;
  actions: SourceActions;
  /** Offered as "Hide Sources" when given; a host that cannot hide the panel leaves it out. */
  onHide?: () => void;
  onProperties: (sourceId: string) => void;
  onFilters: (sourceId: string) => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} className="source-menu" side="top" align="end" sideOffset={6} label="Source actions"
      trigger={<Button.Icon ref={triggerRef} label="More source actions"><DotsThree /></Button.Icon>}>
      <ContextMenu.Item disabled={!selectedSource} onSelect={() => { if (selectedSource) onProperties(selectedSource.id); }}>Properties</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource} onSelect={() => { if (selectedSource) onFilters(selectedSource.id); }}>Filters</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item disabled={!selectedSource} onSelect={() => actions.onCopySource()}><Copy className="size-icon-md" />Copy Source</ContextMenu.Item>
      <ContextMenu.Item disabled={!actions.sourceClipboardAvailable || actions.working} onSelect={actions.onPasteSource}><Plus className="size-icon-md" />Paste Source</ContextMenu.Item>
      <ContextMenu.Separator />
      {selectedSource?.kind === 'group'
        ? <ContextMenu.Item onSelect={() => actions.onUngroupSource()}><StackSimple className="size-icon-md" />Ungroup</ContextMenu.Item>
        : <ContextMenu.Item disabled={!actions.canGroupSelectedSources} onSelect={actions.onGroupSources}><StackSimple className="size-icon-md" />Group Sources</ContextMenu.Item>}
      <ContextMenu.Separator />
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onFitSource(selectedSource)}><ArrowsOutCardinal className="size-icon-md" />Fit to Canvas</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onCenterSource(selectedSource)}><ArrowsOutCardinal className="size-icon-md" />Center</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onStretchSource(selectedSource)}><ArrowsOutCardinal className="size-icon-md" />Stretch to Canvas</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onResetTransform(selectedSource)}><ArrowsOutCardinal className="size-icon-md" />Reset Transform</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item disabled={!selectedSource} onSelect={actions.onRemoveSelectedSource}><X className="size-icon-md" />Delete Source</ContextMenu.Item>
      {onHide && <>
        <ContextMenu.Separator />
        <ContextMenu.Item onSelect={onHide}>Hide Sources</ContextMenu.Item>
      </>}
    </DropdownMenu>
  );
}

const SOURCE_FILTER_OPTIONS = [
  { value: 'all', label: 'All types' },
  { value: 'capture', label: 'Capture' },
  { value: 'media', label: 'Media' },
  { value: 'graphics', label: 'Graphics' },
] as const;

function sourceTypeName(source: StreamSource): string {
  if (source.kind === 'display') return 'Display Capture';
  if (source.kind === 'window') return 'Window Capture';
  if (source.kind === 'camera') return 'Video Capture Device';
  if (source.kind === 'microphone') return 'Audio Input Capture';
  if (source.kind === 'desktop-audio') return 'Audio Output Capture';
  if (source.kind === 'application-audio') return 'Application Audio Capture';
  if (source.kind === 'image') return 'Image';
  if (source.kind === 'slideshow') return 'Image Slideshow';
  if (source.kind === 'presentation') return 'Presentation';
  if (source.kind === 'media') return source.mediaKind === 'audio' ? 'Audio File' : 'Media Source';
  if (source.kind === 'online-video') return 'Online Video';
  if (source.kind === 'browser') return 'Browser Source';
  if (source.kind === 'text') return 'Text';
  if (source.kind === 'color') return 'Color Source';
  if (source.kind === 'ndi') return 'NDI Source';
  if (source.kind === 'host-feed') return 'App Output';
  return source.kind;
}

const ADD_SOURCE_TYPE_NAMES: Record<AddSourceType, string> = {
  screen: 'Display Capture', window: 'Window Capture', audio: 'Audio Output Capture', 'application-audio': 'Application Audio Capture',
  camera: 'Video Capture Device', microphone: 'Audio Input Capture', ndi: 'NDI Source', image: 'Image', slideshow: 'Image Slideshow',
  presentation: 'Presentation', video: 'Media Source', 'audio-file': 'Audio File', 'online-video': 'Online Video', browser: 'Browser Source',
};

function SourceCreateButton({ icon, label, onSelect, thumbnail, selected }: { icon: ReactNode; label: string; onSelect: () => void; thumbnail?: ReactNode; selected?: boolean }) {
  return (
    <ListRow as="button" selected={selected} aria-label={label} title={label} onClick={onSelect}>
      <ListRow.Leading>{thumbnail ?? <span aria-hidden="true">{icon}</span>}</ListRow.Leading>
      <ListRow.Content><Label.sm tone="primary">{label}</Label.sm></ListRow.Content>
    </ListRow>
  );
}

function usePreviewVisibility(elementRef: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false), { rootMargin: '160px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [elementRef]);
  return visible;
}

function ExistingVideoFrame({ video, fallback }: { video: HTMLVideoElement; fallback: ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    let published = false;
    const draw = () => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
        try {
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          if (!published) { published = true; setReady(true); }
        } catch { /* A capture may be stopping while the gallery closes. */ }
      }
    };
    draw();
    const timer = window.setInterval(draw, 250);
    return () => window.clearInterval(timer);
  }, [video]);
  return <>
    <canvas ref={canvasRef} className="sources-add-modal__preview-frame" width={320} height={180} aria-hidden="true" />
    {!ready && <span className="sources-add-modal__preview-fallback">{fallback}</span>}
  </>;
}

const LOCAL_VIDEO_DECODE_LIMIT = 2;
const LOCAL_VIDEO_THUMBNAIL_TIME_SECONDS = 0.25;
let activeLocalVideoDecodes = 0;
const localVideoDecodeQueue: Array<{ cancelled: boolean; acquire: () => void }> = [];

function requestLocalVideoDecode(onAcquire: () => void): () => void {
  const request: { cancelled: boolean; acquired: boolean; acquire: () => void } = { cancelled: false, acquired: false, acquire: () => undefined };
  const releaseNext = () => {
    while (activeLocalVideoDecodes < LOCAL_VIDEO_DECODE_LIMIT && localVideoDecodeQueue.length > 0) {
      const next = localVideoDecodeQueue.shift()!;
      if (!next.cancelled) next.acquire();
    }
  };
  request.acquire = () => {
    if (request.cancelled || request.acquired) return;
    request.acquired = true;
    activeLocalVideoDecodes += 1;
    onAcquire();
  };
  if (activeLocalVideoDecodes < LOCAL_VIDEO_DECODE_LIMIT) request.acquire();
  else localVideoDecodeQueue.push(request);
  return () => {
    if (request.cancelled) return;
    request.cancelled = true;
    if (request.acquired) {
      activeLocalVideoDecodes = Math.max(0, activeLocalVideoDecodes - 1);
      releaseNext();
    }
  };
}

function LocalVideoPreview({ src }: { src: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const releaseRef = useRef<(() => void) | null>(null);
  const sampleTimeRef = useRef<number | null>(null);
  const finishedRef = useRef(false);
  const [granted, setGranted] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (finished) return;
    const release = requestLocalVideoDecode(() => setGranted(true));
    releaseRef.current = release;
    return () => {
      release();
      if (releaseRef.current === release) releaseRef.current = null;
    };
  }, [finished]);

  const captureFirstFrame = (video: HTMLVideoElement) => {
    if (finishedRef.current) return;
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas && context && video.videoWidth > 0 && video.videoHeight > 0) {
      try { context.drawImage(video, 0, 0, canvas.width, canvas.height); } catch { setFailed(true); }
    } else setFailed(true);
    video.pause();
    video.removeAttribute('src');
    video.load();
    releaseRef.current?.();
    finishedRef.current = true;
    setFinished(true);
  };

  const requestSampleFrame = (video: HTMLVideoElement) => {
    if (finishedRef.current || sampleTimeRef.current !== null || video.readyState < HTMLMediaElement.HAVE_METADATA) return;
    const duration = video.duration;
    const target = Number.isFinite(duration) && duration > 0
      ? Math.min(LOCAL_VIDEO_THUMBNAIL_TIME_SECONDS, Math.max(0, duration - 0.02))
      : LOCAL_VIDEO_THUMBNAIL_TIME_SECONDS;
    sampleTimeRef.current = target;
    try {
      if (Math.abs(video.currentTime - target) <= 0.015) {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) captureFirstFrame(video);
      } else video.currentTime = target;
    } catch {
      sampleTimeRef.current = 0;
      if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) captureFirstFrame(video);
    }
  };

  const captureSampleIfReady = (video: HTMLVideoElement) => {
    const target = sampleTimeRef.current;
    if (finishedRef.current || target === null || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (video.currentTime + 0.03 < target) return;
    captureFirstFrame(video);
  };

  return (
    <>
      <canvas ref={canvasRef} className="sources-add-modal__preview-frame" width={320} height={180} aria-hidden="true" />
      {!finished && granted && <video
        className="sources-add-modal__video-decoder"
        crossOrigin="anonymous"
        src={src}
        preload="auto"
        muted
        playsInline
        aria-hidden="true"
        tabIndex={-1}
        onLoadedMetadata={(event) => requestSampleFrame(event.currentTarget)}
        onLoadedData={(event) => {
          requestSampleFrame(event.currentTarget);
          captureSampleIfReady(event.currentTarget);
        }}
        onSeeked={(event) => captureSampleIfReady(event.currentTarget)}
        onError={(event) => {
          const video = event.currentTarget;
          if (finishedRef.current) return;
          video.removeAttribute('src');
          video.load();
          finishedRef.current = true;
          setFailed(true);
          releaseRef.current?.();
          setFinished(true);
        }}
      />}
      {!granted && !finished && <span className="sources-add-modal__preview-fallback">{sourceIcon('media', 'video')}</span>}
      {failed && <span className="sources-add-modal__preview-fallback">{sourceIcon('media', 'video')}</span>}
    </>
  );
}

function SourcePreview({ source, menu }: { source: StreamSource; menu: AddSourceMenuActions }) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const visible = usePreviewVisibility(wrapperRef);
  const viewport = source.kind === 'browser' && menu.project
    ? { width: menu.project.output.baseWidth, height: menu.project.output.baseHeight }
    : undefined;
  const runtimeId = source.kind === 'text' || source.kind === 'color' || source.kind === 'microphone'
    || source.kind === 'desktop-audio' || source.kind === 'application-audio'
    ? '' : getSourceRuntimeId(source, viewport);
  const imageElements = menu.previewElements?.imageElements;
  const videoElements = menu.previewElements?.videoElements;
  const video = videoElements?.get(runtimeId);
  const localVideoSource = source.kind === 'media' && source.mediaKind === 'video' && source.assetId
    ? { src: mediaAssetUrl(source.assetId, source.assetExtension ?? 'mp4') }
    : null;
  const isLocalVideoAsset = localVideoSource !== null;
  const stagedVideoIsDrawable = video !== undefined && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    && video.videoWidth > 0 && video.videoHeight > 0;
  const useStagedVideoFrame = video !== undefined && stagedVideoIsDrawable && (!isLocalVideoAsset || !video.paused);

  let image: HTMLImageElement | undefined;
  let imageAsset: { assetId: string; assetExtension: string } | undefined;
  if (source.kind === 'image' && source.assetId) {
    image = imageElements?.get(runtimeId);
    imageAsset = { assetId: source.assetId, assetExtension: source.assetExtension ?? 'png' };
  } else if (source.kind === 'slideshow' || source.kind === 'presentation') {
    const slides = sourceSlideImages(source);
    const index = currentSourceSlideIndex(source);
    const slide = slides[index] ?? slides[0];
    if (slide) {
      image = imageElements?.get(slideshowImageElementKey(runtimeId, slides, index));
      imageAsset = slide;
    }
  } else if (isPageSource(source)) {
    image = imageElements?.get(runtimeId);
  }

  const imageSrc = image?.src && image.dataset.sourceUnavailable !== 'true'
    ? image.src
    : imageAsset ? mediaAssetUrl(imageAsset.assetId, imageAsset.assetExtension) : undefined;
  const isAudio = source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio'
    || (source.kind === 'media' && source.mediaKind === 'audio');
  const previewKind = isAudio ? 'audio' : source.kind === 'color' ? 'color' : source.kind === 'text' ? 'text'
    : imageSrc ? 'image' : isLocalVideoAsset && !useStagedVideoFrame ? 'video' : video ? 'live-video'
      : 'icon';

  return (
    <div ref={wrapperRef} className={`sources-add-modal__preview${source.kind === 'color' ? ' is-color' : ''}`} data-preview-kind={previewKind} aria-hidden="true">
      {isAudio ? <span className="sources-add-modal__preview-fallback">{sourceIcon(source.kind, source.mediaKind)}</span>
        : source.kind === 'color' ? <span className="sources-add-modal__preview-color" style={{ backgroundColor: source.color ?? '#17191f' }} />
          : source.kind === 'text' ? <span className="sources-add-modal__preview-text">{source.text || source.name}</span>
            : imageSrc && visible ? <img className="sources-add-modal__preview-frame" src={imageSrc} alt="" loading="lazy" />
              : localVideoSource && visible && !useStagedVideoFrame
                  ? <LocalVideoPreview src={localVideoSource.src} />
                  : video && visible ? <ExistingVideoFrame video={video} fallback={sourceIcon(source.kind, source.mediaKind)} />
                    : localVideoSource && visible
                      ? <LocalVideoPreview src={localVideoSource.src} />
                  : <span className="sources-add-modal__preview-fallback">{sourceIcon(source.kind, source.mediaKind)}</span>}
    </div>
  );
}

function CompositionThumbnail({ scene, menu }: { scene: StreamScene; menu: AddSourceMenuActions }) {
  const project = menu.project;
  const runtimeScene = project?.scenes.find((item) => item.id === scene.id);
  if (!project || !runtimeScene || !menu.previewElements) return null;
  return (
    <span className="sources-add-modal__composition-thumb" aria-hidden="true">
      <SceneThumbnail project={project} scene={runtimeScene} videoElements={menu.previewElements.videoElements} imageElements={menu.previewElements.imageElements} />
    </span>
  );
}

/** The Sources header's "+" button. It opens `AddSourceDialog`. */
export function AddSourceButton({ onOpen, triggerRef }: { onOpen: () => void; triggerRef: TriggerRef }) {
  return <Button.Icon ref={triggerRef} label="Add source" onClick={onOpen}><Plus /></Button.Icon>;
}

/** Creates a source or reuses one. */
export function AddSourceDialog({ open, onOpenChange, triggerRef, menu }: {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
  triggerRef: TriggerRef;
  menu: AddSourceMenuActions;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ReusableSourceCategory | 'all'>('all');
  const [type, setType] = useState<AddSourceType | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(open);
  const skipRestoreFocusRef = useRef(false);
  const filteredSources = useMemo(() => filterReusableSources(menu.reusableSources ?? [], query, category), [menu.reusableSources, query, category]);

  useEffect(() => {
    if (!open && wasOpenRef.current && !skipRestoreFocusRef.current) triggerRef.current?.focus();
    wasOpenRef.current = open;
    skipRestoreFocusRef.current = false;
  }, [open, triggerRef]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCategory('all');
      setType(null);
    }
  }, [open]);

  const runCreate = (action: () => void) => {
    skipRestoreFocusRef.current = true;
    onOpenChange(false);
    action();
  };

  const closeByUser = () => {
    skipRestoreFocusRef.current = false;
    onOpenChange(false);
  };

  const sourceChoice = ({ source, sceneName }: ReusableSource) => (
    <Tile
      key={source.id}
      data-testid="source-gallery-card"
      title={`${source.name} · ${sourceTypeName(source)} · ${sceneName}`}
      aria-label={`${source.name}, ${sourceTypeName(source)}, ${sceneName}`}
      disabled={!menu.onReuseSource}
      onClick={() => { if (menu.onReuseSource) runCreate(() => menu.onReuseSource?.(source.id)); }}
    >
      <Tile.Media aspect="16 / 9"><SourcePreview source={source} menu={menu} /></Tile.Media>
      <Tile.Caption className="flex-col items-stretch gap-0.5">
        <Label.sm tone="primary">{source.name}</Label.sm>
        <Label.sm tone="muted">{sourceTypeName(source)} · {sceneName}</Label.sm>
      </Tile.Caption>
    </Tile>
  );

  const typeButton = (value: AddSourceType, icon: ReactNode) => (
    <SourceCreateButton icon={icon} label={ADD_SOURCE_TYPE_NAMES[value]} selected={type === value} onSelect={() => setType(value)} />
  );
  const sameType = type ? (menu.reusableSources ?? []).filter(({ source }) => isSourceOfType(source, type)) : [];

  return (
    <>
      <Modal open={open} onClose={closeByUser} size="lg" className="sources-add-modal" initialFocus={filterRef}>
        <Modal.Header><Modal.Title>Add Source</Modal.Title></Modal.Header>
        <Modal.Body className="sources-add-modal__body">
          <aside className="sources-add-modal__create" aria-label="Source types">
            <ScrollArea className="sources-add-modal__create-scroll" aria-label="Source types" viewportProps={{ tabIndex: 0 }}>
              <div className="sources-add-modal__create-group">
                <SourceCreateButton icon={<StackSimple className="size-icon-md" />} label="Existing sources" selected={type === null} onSelect={() => setType(null)} />
              </div>
              <div className="sources-add-modal__create-group" role="group" aria-labelledby="sources-add-modal-capture-title">
                <Label.sm id="sources-add-modal-capture-title" tone="muted" weight="strong" className="mb-1 ml-2">Capture</Label.sm>
                {typeButton('screen', <Monitor className="size-icon-md" />)}
                {typeButton('window', <AppWindow className="size-icon-md" />)}
                {menu.desktopAudioMode === 'system-tap'
                  ? <SourceCreateButton icon={<Headphones className="size-icon-md" />} label={ADD_SOURCE_TYPE_NAMES.audio} onSelect={() => runCreate(menu.onAddSystemAudioCapture)} />
                  : menu.desktopAudioMode !== 'unavailable' && typeButton('audio', <Headphones className="size-icon-md" />)}
                {menu.applicationAudioSupported && typeButton('application-audio', <Headphones className="size-icon-md" />)}
                {typeButton('camera', <Webcam className="size-icon-md" />)}
                {typeButton('microphone', <Microphone className="size-icon-md" />)}
                {typeButton('ndi', <Globe className="size-icon-md" />)}
              </div>
              {menu.hostFeeds && menu.hostFeeds.feeds.length > 0 && <div className="sources-add-modal__create-group" role="group" aria-labelledby="sources-add-modal-host-title">
                <Label.sm id="sources-add-modal-host-title" tone="muted" weight="strong" className="mb-1 ml-2">{menu.hostFeeds.label}</Label.sm>
                {menu.hostFeeds.feeds.map((feed) => <SourceCreateButton key={feed.id} icon={sourceIcon('host-feed')} label={feed.name} onSelect={() => runCreate(() => menu.hostFeeds!.onAdd(feed.id))} />)}
              </div>}
              <div className="sources-add-modal__create-group" role="group" aria-labelledby="sources-add-modal-media-title">
                <Label.sm id="sources-add-modal-media-title" tone="muted" weight="strong" className="mb-1 ml-2">Media</Label.sm>
                {typeButton('image', <ImageIcon className="size-icon-md" />)}
                {typeButton('slideshow', <Images className="size-icon-md" />)}
                {typeButton('presentation', <PresentationChart className="size-icon-md" />)}
                {typeButton('video', <FileVideo className="size-icon-md" />)}
                {typeButton('audio-file', <FileAudio className="size-icon-md" />)}
                {typeButton('online-video', <MonitorPlay className="size-icon-md" />)}
                {typeButton('browser', <Globe className="size-icon-md" />)}
              </div>
              <div className="sources-add-modal__create-group" role="group" aria-labelledby="sources-add-modal-graphics-title">
                <Label.sm id="sources-add-modal-graphics-title" tone="muted" weight="strong" className="mb-1 ml-2">Graphics</Label.sm>
                <SourceCreateButton icon={<TextT className="size-icon-md" />} label="Text" onSelect={() => runCreate(menu.onAddText)} />
                <SourceCreateButton icon={<StackSimple className="size-icon-md" />} label="Color Source" onSelect={() => runCreate(menu.onAddColor)} />
              </div>
              <div className="sources-add-modal__create-group" role="group" aria-labelledby="sources-add-modal-compositions-title">
                <Label.sm id="sources-add-modal-compositions-title" tone="muted" weight="strong" className="mb-1 ml-2">Compositions</Label.sm>
                {menu.referenceableScenes.map((scene) => <SourceCreateButton key={scene.id} icon={<Layout className="size-icon-md" />} thumbnail={<CompositionThumbnail scene={scene} menu={menu} />} label={scene.name} onSelect={() => runCreate(() => menu.onAddSceneReference(scene))} />)}
                {menu.referenceableScenes.length === 0 && <p className="sources-add-modal__unavailable">No other compositions available.</p>}
              </div>
            </ScrollArea>
          </aside>
          <section className="sources-add-modal__existing" aria-labelledby="sources-add-modal-existing-title">
            <div className="sources-add-modal__section-heading">
              <Heading.sm id="sources-add-modal-existing-title" tone="primary">{type ? ADD_SOURCE_TYPE_NAMES[type] : 'Existing sources'}</Heading.sm>
            </div>
            {type ? menu.renderPane(type, sameType.length > 0 && <section className="sources-add-modal__pane-section" aria-labelledby="sources-add-modal-same-type-title">
              <div className="flex min-h-row-md items-center"><Label.sm id="sources-add-modal-same-type-title" tone="muted" weight="strong">Existing</Label.sm></div>
              <div className="sources-add-modal__source-tiles">{sameType.map(sourceChoice)}</div>
            </section>) : <>
            <div className="sources-add-modal__filters">
              <TextField
                ref={filterRef}
                type="search"
                size="lg"
                className="w-full max-w-80"
                aria-label="Filter existing sources"
                placeholder="Filter by name or scene"
                value={query}
                onValueChange={setQuery}
              >
                <MagnifyingGlass className="order-first size-icon-md shrink-0 text-tertiary" aria-hidden="true" />
                {query && <Button.Icon size="sm" variant="ghost" label="Clear source filter" onClick={() => setQuery('')}><X /></Button.Icon>}
              </TextField>
              <Field labelPlacement="hidden" className="w-28 shrink-0">
                <Field.Label>Source type</Field.Label>
                <Select<ReusableSourceCategory | 'all'> size="sm" value={category} onValueChange={setCategory}>
                  {SOURCE_FILTER_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
                </Select>
              </Field>
            </div>
            <ScrollArea className="sources-add-modal__source-scroll" viewportClassName={filteredSources.length === 0 ? DOCK_BODY_VIEWPORT : undefined} aria-label="Existing sources" viewportProps={{ tabIndex: 0 }}>
              {filteredSources.length > 0
                ? <div className="sources-add-modal__source-list">{filteredSources.map(sourceChoice)}</div>
                : <EmptyState.Root fill className="min-h-fit">
                  <EmptyState.Icon><StackSimple className="size-icon-lg" /></EmptyState.Icon>
                  <EmptyState.Title>{query ? 'No matches' : 'No reusable sources'}</EmptyState.Title>
                </EmptyState.Root>}
            </ScrollArea>
            </>}
          </section>
        </Modal.Body>
      </Modal>
    </>
  );
}
