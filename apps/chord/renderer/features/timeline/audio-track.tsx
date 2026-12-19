// The audio track row: header (file name, or an import affordance when
// there is none) and a canvas-drawn waveform for the currently visible time
// range only.
import { useEffect, useRef } from 'react';
import { Button } from '@lumacast/ui';
import { useChordStore } from '../../store';
import { describeMediaFailure } from '../../utils/media-failure';
import { timelineEndMs } from '../../utils/timeline-end';
import { useAudioWaveform } from './use-audio-waveform';
import { msToPx } from './timeline-math';

export const AUDIO_TRACK_HEIGHT_PX = 56;

export function AudioTrack({ onImportAudio, onRelinkAudio }: { onImportAudio: () => void; onRelinkAudio?: () => void }) {
  // Primitive selectors: cue edits must not re-render the waveform row.
  const audioName = useChordStore((state) => state.document.project.audio?.name);
  const audio = audioName !== undefined;
  const audioUrl = useChordStore((state) => state.media.audioUrl);
  const audioMissing = useChordStore((state) => state.mediaMissing.audio);
  const audioFailure = useChordStore((state) => state.mediaFailures.audio);
  const scrollMs = useChordStore((state) => state.timeline.scrollMs);
  const zoom = useChordStore((state) => state.timeline.zoom);
  const viewportWidth = useChordStore((state) => state.timeline.viewportWidth);

  const waveform = useAudioWaveform(audioUrl ?? undefined);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const durationMs = useChordStore((state) => timelineEndMs(state.document.project));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(0, viewportWidth);
    const height = AUDIO_TRACK_HEIGHT_PX;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const peaks = waveform.peaks;
    if (peaks.length === 0 || durationMs <= 0) return;

    const brandColor = getComputedStyle(document.documentElement).getPropertyValue('--color-brand').trim();
    ctx.fillStyle = brandColor || 'currentColor';
    const midY = height / 2;
    const startMs = scrollMs;
    const endMs = scrollMs + (width / zoom) * 1000;
    const startIndex = Math.max(0, Math.floor((startMs / durationMs) * peaks.length) - 1);
    const endIndex = Math.min(peaks.length, Math.ceil((endMs / durationMs) * peaks.length) + 1);

    for (let index = startIndex; index < endIndex; index += 1) {
      const peakMs = (index / peaks.length) * durationMs;
      const x = msToPx(peakMs - startMs, zoom);
      if (x < -1 || x > width + 1) continue;
      const barHeight = Math.max(1, (peaks[index] ?? 0) * (height / 2 - 2));
      ctx.fillRect(x, midY - barHeight, 1, barHeight * 2);
    }
  }, [waveform.peaks, scrollMs, zoom, viewportWidth, durationMs]);

  return (
    <div className="flex border-b border-secondary" style={{ height: AUDIO_TRACK_HEIGHT_PX }} data-ui-region="audio-track">
      <div className="flex w-32 shrink-0 flex-col justify-center gap-0.5 border-r border-secondary bg-primary px-2">
        <span className="text-label-sm text-secondary">Audio</span>
        {audio ? (
          <span className={audioMissing ? 'truncate text-body-sm text-error' : 'truncate text-body-sm text-tertiary'} title={audioName}>{audioName}</span>
        ) : (
          <Button variant="ghost" size="sm" onClick={onImportAudio} className="w-fit">
            Import audio
          </Button>
        )}
      </div>
      <div className="relative flex-1 overflow-hidden bg-secondary">
        {audio && audioMissing ? (
          <div role="alert" className="absolute inset-0 flex items-center justify-center gap-2 px-2 text-body-sm text-error" data-ui-region="audio-missing">
            <span className="min-w-0 truncate" title={describeMediaFailure('Audio', audioFailure)}>{describeMediaFailure('Audio', audioFailure)}</span>
            <Button variant="ghost" size="sm" onClick={onRelinkAudio ?? onImportAudio}>
              Relink…
            </Button>
          </div>
        ) : audio ? (
          <>
            <canvas ref={canvasRef} className="absolute inset-0" />
            {waveform.status === 'ready' ? null : (
              <div
                role="status"
                className="pointer-events-none absolute inset-0 flex items-center justify-center text-body-sm text-tertiary"
                data-ui-region="waveform-status"
              >
                {waveform.status === 'unavailable' ? 'Waveform unavailable' : 'Reading waveform…'}
              </div>
            )}
          </>
        ) : (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-body-sm text-tertiary">
            Drop an audio file here
          </div>
        )}
      </div>
    </div>
  );
}
