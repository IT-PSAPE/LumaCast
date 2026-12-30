import { useProjectContent } from '../../contexts/use-project-content';
import { Figure, FigureRow, FigureTable } from './figure-table';
import { useMetricsStore, type VideoPlace, type VideoQualitySample } from './metrics-store';
import { formatClock, formatNumber } from './observability-format';
import { SectionShell } from './section-shell';
import { useStreamSourceNames } from './status-figures';

const PLACES: Record<VideoPlace, string> = {
  'video-layer': 'Show, video layer',
  slide: 'Show, slides and overlays',
  stream: 'Stream',
  'stream-preview': 'Stream, Preview only',
  window: 'This window',
};
const PLACE_ORDER = Object.keys(PLACES) as VideoPlace[];

export function VideosSection() {
  const samples = useMetricsStore((s) => s.videoQualities);
  const videos = Object.values(samples).sort((a, b) => PLACE_ORDER.indexOf(a.place) - PLACE_ORDER.indexOf(b.place));
  return (
    <SectionShell title="Videos">
      {videos.length === 0 ? <p className="text-body-sm text-tertiary">No video is open.</p> : (
        <FigureTable label="Videos" columns={['Video', 'Position', 'Pictures', 'Skipped']}>
          {videos.map((video) => <VideoRow key={video.elementKey} video={video} />)}
        </FigureTable>
      )}
    </SectionShell>
  );
}

function VideoRow({ video }: { video: VideoQualitySample }) {
  const { mediaAssets } = useProjectContent();
  const sourceNames = useStreamSourceNames();
  const name = (video.sourceId && sourceNames[video.sourceId]) || mediaAssets.find((asset) => asset.src === video.src)?.name || video.label;
  return (
    <FigureRow name={name} note={PLACES[video.place]}>
      {/* A camera or a screen has no length. */}
      <Figure>{video.durationSeconds > 0 ? `${formatClock(video.currentTimeSeconds)} / ${formatClock(video.durationSeconds)}` : 'Live'}</Figure>
      <Figure muted={!video.isPlaying}>{video.isPlaying ? `${Math.round(video.decodedFps)}/s` : 'Not playing'}</Figure>
      <Figure>{formatNumber(video.droppedVideoFrames)} of {formatNumber(video.totalVideoFrames)}</Figure>
    </FigureRow>
  );
}
