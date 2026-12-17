import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Button, EmptyState, Label, Paragraph, RangeSlider, SegmentedControl, Spinner } from '@lumacast/ui';
import type { Crop, FileInfo, Preview, Settings } from '../shared/api';
import type { Mode } from '../shared/formats';
import './editor.css';

type EditorProps = {
  file: FileInfo; settings: Settings; onSettings: (settings: Settings) => void; disabled?: boolean;
};

type PreviewState = { key: string; value: Preview };

function usePreview(file: FileInfo, page?: number) {
  const key = `${file.id}/${page ?? ''}`;
  const [resolved, setResolved] = useState<PreviewState>();
  const request = useRef<{ key: string; result: Promise<Preview> } | null>(null);
  useEffect(() => {
    if (!file.previewable) return;
    let active = true;
    if (request.current?.key !== key) {
      request.current = { key, result: window.recast.preview(file.id, page).catch((): Preview => ({})) };
    }
    void request.current.result.then((value) => { if (active) setResolved({ key, value }); });
    return () => { active = false; };
  }, [file.id, file.previewable, key, page]);
  if (!file.previewable) return {};
  return resolved?.key === key ? resolved.value : undefined;
}

function PreviewStatus({ loading, children }: { loading: boolean; children?: string }) {
  return <EmptyState.Root className="w-full" role="status">
    {loading && <EmptyState.Icon><Spinner size="sm" /></EmptyState.Icon>}
    <EmptyState.Title>{loading ? 'Loading preview…' : children}</EmptyState.Title>
  </EmptyState.Root>;
}

function surfaceStyle(width: number, height: number) {
  return { '--image-ratio': width / height } as CSSProperties;
}

function ImagePreview({ file, settings, onSettings, disabled }: EditorProps) {
  const [view, setView] = useState('source');
  const value = usePreview(file);
  const anchor = useRef<{ x: number; y: number; clientX: number; clientY: number; pointerId: number; moving?: Crop } | undefined>(undefined);
  const width = file.width ?? 1;
  const height = file.height ?? 1;
  const region = settings.crop ?? { x: 0, y: 0, width, height };
  const turned = settings.rotation === 90 || settings.rotation === 270;
  const validCrop = region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0
    && region.x + region.width <= width && region.y + region.height <= height;
  const outputWidth = settings.resizeWidth ?? (turned ? region.height : region.width);
  const outputHeight = Math.max(1, Math.round(outputWidth * (turned ? region.width / region.height : region.height / region.width)));
  const validFrame = validCrop && outputWidth > 0 && Number.isInteger(outputWidth) && Number.isFinite(outputHeight);
  const source = view === 'source';

  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(width - 1, Math.max(0, Math.round((event.clientX - rect.left) / rect.width * width))),
      y: Math.min(height - 1, Math.max(0, Math.round((event.clientY - rect.top) / rect.height * height))),
    };
  }

  function drawCrop(event: PointerEvent<HTMLDivElement>) {
    const start = anchor.current;
    if (!start || disabled || event.pointerId !== start.pointerId || Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 3) return;
    const end = point(event);
    if (start.moving) {
      const crop = start.moving;
      onSettings({ ...settings, crop: {
        ...crop, x: Math.max(0, Math.min(width - crop.width, crop.x + end.x - start.x)),
        y: Math.max(0, Math.min(height - crop.height, crop.y + end.y - start.y)),
      } });
      return;
    }
    onSettings({ ...settings, crop: {
      x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x) + 1, height: Math.abs(end.y - start.y) + 1,
    } });
  }

  return <section className="recast-preview" aria-label="Image workspace">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Label.sm tone="primary" weight="strong">Image preview</Label.sm>
      <SegmentedControl value={view} onValueChange={setView} label="Image preview view">
        <SegmentedControl.Label value="source">Source</SegmentedControl.Label>
        <SegmentedControl.Label value="edited">Edited</SegmentedControl.Label>
      </SegmentedControl>
    </div>
    <div className="recast-stage">
      {!value?.thumbnail ? <PreviewStatus loading={!value}>Image preview unavailable</PreviewStatus>
        : source ? <div className="recast-image-surface" data-croppable={!disabled || undefined} style={surfaceStyle(width, height)}
          onPointerDown={(event) => {
            if (disabled || event.button !== 0 || !event.isPrimary) return;
            const target = event.target as HTMLElement;
            const corner = target.dataset.corner;
            const origin = corner ? {
              x: corner.endsWith('left') ? region.x + region.width - 1 : region.x,
              y: corner.startsWith('top') ? region.y + region.height - 1 : region.y,
            } : point(event);
            anchor.current = { ...origin, clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId,
              moving: target.hasAttribute('data-movable') ? region : undefined };
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerMove={drawCrop} onPointerUp={(event) => { drawCrop(event); anchor.current = undefined; }}
          onLostPointerCapture={() => { anchor.current = undefined; }}>
          <img src={value.thumbnail} alt="Source file preview" draggable={false} />
          {settings.crop && validCrop && <span className="recast-crop-outline" aria-hidden="true"
            data-movable={!disabled && (region.width < width || region.height < height) || undefined} style={{
            left: `${region.x / width * 100}%`, top: `${region.y / height * 100}%`,
            width: `${region.width / width * 100}%`, height: `${region.height / height * 100}%`,
          }}>
            {['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((corner) => <i key={corner} data-corner={corner} />)}
          </span>}
        </div> : validFrame
          ? <EditedFrame src={value.thumbnail} width={width} height={height} region={region} rotation={settings.rotation ?? 0}
            outputWidth={outputWidth} outputHeight={outputHeight} opaque={settings.format === 'jpg'} />
          : <PreviewStatus loading={false}>Check the crop and resize values to preview the edit.</PreviewStatus>}
    </div>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <Paragraph.xs tone="secondary">{source ? settings.crop && validCrop ? 'Drag a corner to resize the crop.' : 'Drag on the image to crop.' : 'Crop, rotation, and resize preview.'}</Paragraph.xs>
      <Label.xs tone="secondary" className="tabular-nums">{source && settings.crop && validCrop
        ? `Selection ${region.width} × ${region.height} px`
        : source ? `${width} × ${height} px` : validFrame ? `Output ${outputWidth} × ${outputHeight} px` : ''}</Label.xs>
    </div>
  </section>;
}

function EditedFrame({ src, width, height, region, rotation, outputWidth, outputHeight, opaque }: {
  src: string; width: number; height: number; region: Crop; rotation: number; outputWidth: number; outputHeight: number; opaque: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [bitmap, setBitmap] = useState<HTMLImageElement>();
  useEffect(() => {
    const image = new Image();
    image.onload = () => setBitmap(image);
    image.src = src;
    return () => { image.onload = null; };
  }, [src]);
  const { x, y, width: cropWidth, height: cropHeight } = region;
  useEffect(() => {
    const element = canvas.current;
    if (!element || !bitmap) return;
    const limit = Math.min(1, 900 / Math.max(outputWidth, outputHeight));
    element.width = Math.max(1, Math.round(outputWidth * limit));
    element.height = Math.max(1, Math.round(outputHeight * limit));
    const ctx = element.getContext('2d');
    if (!ctx) return;
    if (opaque) {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, element.width, element.height);
    }
    const sideways = rotation === 90 || rotation === 270;
    const w = sideways ? element.height : element.width;
    const h = sideways ? element.width : element.height;
    ctx.translate(element.width / 2, element.height / 2);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.drawImage(bitmap,
      x * bitmap.naturalWidth / width, y * bitmap.naturalHeight / height,
      cropWidth * bitmap.naturalWidth / width, cropHeight * bitmap.naturalHeight / height,
      -w / 2, -h / 2, w, h);
  }, [bitmap, width, height, x, y, cropWidth, cropHeight, rotation, outputWidth, outputHeight, opaque]);
  return <div className="recast-image-surface" style={surfaceStyle(outputWidth, outputHeight)}>
    <canvas ref={canvas} role="img" aria-label="Edited image framing" />
  </div>;
}

export function timecode(time: number) {
  const hundredths = Math.max(0, Math.round(time * 100));
  return `${Math.floor(hundredths / 6000)}:${String(Math.floor(hundredths / 100) % 60).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`;
}

function MediaPreview({ file, settings, onSettings, disabled }: EditorProps) {
  const value = usePreview(file);
  const player = useRef<HTMLMediaElement | null>(null);
  const stopAtEnd = useRef(false);
  const [position, setPosition] = useState(0);
  const [playingSelection, setPlayingSelection] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [nativeDuration, setNativeDuration] = useState(0);
  const duration = file.duration ?? nativeDuration;
  const start = settings.start ?? 0;
  const end = settings.end ?? duration;
  const valid = start >= 0 && end > start && end <= duration + 0.01;
  const ready = !!value?.mediaUrl && !playbackError;
  const instant = Math.min(duration, Math.round(position * 100) / 100);
  function mark(edge: 'start' | 'end') {
    const time = Math.min(duration, Math.round((player.current?.currentTime ?? position) * 100) / 100);
    if (edge === 'start' ? time < end : time > start) onSettings({ ...settings, [edge]: time });
  }
  useEffect(() => {
    if (!playingSelection) return;
    let frame: number;
    function checkBoundary() {
      const media = player.current;
      if (!media || !stopAtEnd.current) return;
      if (media.currentTime >= end) {
        media.pause();
        media.currentTime = Math.min(media.duration, end);
      } else frame = requestAnimationFrame(checkBoundary);
    }
    frame = requestAnimationFrame(checkBoundary);
    return () => cancelAnimationFrame(frame);
  }, [end, playingSelection]);
  const common = {
    src: value?.mediaUrl, controls: true, preload: 'metadata',
    ref: (element: HTMLMediaElement | null) => { player.current = element; },
    onLoadedMetadata: () => { if (Number.isFinite(player.current?.duration)) setNativeDuration(player.current!.duration); },
    onTimeUpdate: () => {
      const media = player.current;
      if (!media) return;
      if (stopAtEnd.current && media.currentTime >= end) {
        media.pause();
        media.currentTime = Math.min(media.duration, end);
      }
      setPosition(media.currentTime);
    },
    onSeeked: () => { if (player.current) setPosition(player.current.currentTime); },
    onPause: () => { stopAtEnd.current = false; setPlayingSelection(false); },
    onEnded: () => { stopAtEnd.current = false; setPlayingSelection(false); },
    onError: () => { setPlaybackError(true); setPlayingSelection(false); },
  };

  function previewSelection() {
    const media = player.current;
    if (!media) return;
    if (playingSelection) { media.pause(); return; }
    media.currentTime = start;
    stopAtEnd.current = true;
    setPlayingSelection(true);
    void media.play().catch(() => { stopAtEnd.current = false; setPlayingSelection(false); });
  }

  return <section className="recast-preview" aria-label="Media workspace">
    <Label.sm tone="primary" weight="strong">{file.category === 'audio' ? 'Audio preview' : 'Video preview'}</Label.sm>
    {!value ? <PreviewStatus loading /> : ready ? (file.category === 'video'
      // eslint-disable-next-line jsx-a11y/media-has-caption -- The user supplies the local source.
      ? <video {...common} className="recast-video" aria-label="Source video preview" poster={value.thumbnail} />
      // eslint-disable-next-line jsx-a11y/media-has-caption -- The user supplies the local source.
      : <audio {...common} className="w-full" aria-label="Source audio preview" />)
      : <>
        {value.thumbnail && <img className="recast-video" src={value.thumbnail} alt="Source video still" />}
        <Paragraph.xs tone="secondary">Playback unavailable for this format. Set the trim range below or enter exact times.</Paragraph.xs>
      </>}
    {duration > 0 && <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label.sm tone="primary">Trim range</Label.sm>
        {valid && <Label.xs tone="secondary" className="tabular-nums">{timecode(end - start)} selected</Label.xs>}
      </div>
      <RangeSlider value={valid ? [start, Math.min(end, duration)] : [0, duration]} min={0} max={duration} step={Math.min(0.01, duration)}
        disabled={disabled} startLabel="Trim start" endLabel="Trim end" formatValue={timecode}
        onValueChange={([nextStart, nextEnd]) => {
          const handleTime = nextStart !== start ? nextStart : nextEnd;
          if (player.current && nativeDuration > 0) { player.current.pause(); player.current.currentTime = handleTime; }
          onSettings({ ...settings, start: nextStart, end: nextEnd });
        }} />
      <div className="flex justify-between gap-2">
        <Label.xs tone="secondary" className="tabular-nums">{timecode(0)}</Label.xs>
        <Label.xs tone="secondary" className="tabular-nums">{timecode(duration)}</Label.xs>
      </div>
    </div>}
    {ready && duration > 0 && <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={!valid || nativeDuration <= 0} onClick={previewSelection}>
        {playingSelection ? 'Pause selection' : 'Play selection'}
      </Button>
      <Button variant="ghost" size="sm" disabled={disabled || nativeDuration <= 0 || instant >= end}
        onClick={() => mark('start')}>Set start here</Button>
      <Button variant="ghost" size="sm" disabled={disabled || nativeDuration <= 0 || instant <= start}
        onClick={() => mark('end')}>Set end here</Button>
    </div>}
  </section>;
}

function DocumentPreview({ file, initialPage }: { file: FileInfo; initialPage: number }) {
  const [page, setPage] = useState(initialPage);
  const value = usePreview(file, page);
  return <section className="recast-preview" aria-label="PDF workspace">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Label.sm tone="primary" weight="strong">Source PDF</Label.sm>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
        <Label.xs tone="secondary" className="tabular-nums" aria-live="polite">Page {page} of {file.pages}</Label.xs>
        <Button variant="outline" size="sm" disabled={page >= (file.pages ?? 1)} onClick={() => setPage(page + 1)}>Next</Button>
      </div>
    </div>
    <div className="recast-stage">
      {value?.thumbnail ? <img className="recast-document" src={value.thumbnail} alt={`Source PDF page ${page}`} />
        : <PreviewStatus loading={!value}>Page preview unavailable</PreviewStatus>}
    </div>
  </section>;
}

export function SourcePreview({ mode, ...props }: EditorProps & { mode: Mode }) {
  const { file, settings } = props;
  if (mode !== 'edit') return null;
  if (file.category === 'image') return <ImagePreview key={file.id} {...props} />;
  if (file.category === 'audio' || file.category === 'video') return <MediaPreview key={file.id} {...props} />;
  if (file.category === 'pdf') {
    const first = settings.firstPage ?? 1;
    const initialPage = Number.isInteger(first) && first >= 1 && first <= (file.pages ?? 1) ? first : 1;
    return <DocumentPreview key={`${file.id}/${initialPage}`} file={file} initialPage={initialPage} />;
  }
  return null;
}
