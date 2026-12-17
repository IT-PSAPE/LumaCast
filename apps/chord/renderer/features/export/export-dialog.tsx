// Export dialog: video/audio/image settings, an estimated file size, and
// progress. Copy stays terse — the controls speak for themselves (see
// AGENTS.md's UI Copy rules).
import { useMemo, useState } from 'react';
import { formatBytes } from '@lumacast/kernel';
import { Checkbox, Modal, Progress, Button, SegmentedControl, Select, Field } from '@lumacast/ui';
import {
  EXPORT_CONTAINERS,
  defaultExportSettings,
  estimateBitrate,
  findContainer,
  type AudioOnlyFormat,
  type ExportAudioCodec,
  type ExportContainer,
  type ExportQuality,
  type ExportSettings,
  type ExportVideoCodec,
  type VideoExportSettings,
} from '../../../shared/export-presets';
import { COMPOSITION_PRESETS, FRAME_RATES, type FrameRate } from '../../../shared/project';
import { useChordStore } from '../../store';
import { resolveTimelineEndMs } from '../../rendering/build-frame-scene';
import { confirmChoice } from '../../components/confirm-dialog';
import { estimateAudioBitrate, missingExportMedia } from './export-plan';
import { useExport } from './use-export';

type ExportKind = ExportSettings['kind'];

const QUALITIES: readonly ExportQuality[] = ['low', 'medium', 'high', 'very-high'];
const AUDIO_FORMATS: readonly AudioOnlyFormat[] = ['m4a', 'mp3', 'wav'];

const QUALITY_LABELS: Record<ExportQuality, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  'very-high': 'Very high',
};

const VIDEO_CODEC_LABELS: Record<ExportVideoCodec, string> = {
  avc: 'H.264 (AVC)',
  hevc: 'H.265 (HEVC)',
  vp9: 'VP9',
  av1: 'AV1',
};

const AUDIO_CODEC_LABELS: Record<ExportAudioCodec, string> = {
  aac: 'AAC',
  opus: 'Opus',
};

const RESOLUTION_PRESETS: ReadonlyArray<{ id: string; label: string; width: number; height: number }> = [
  { id: '720p', label: '720p', width: 1280, height: 720 },
  { id: '1080p', label: '1080p', width: 1920, height: 1080 },
  { id: '4k', label: '4K', width: 3840, height: 2160 },
];

function formatEta(etaMs: number | null): string {
  if (etaMs === null) return '';
  const totalSeconds = Math.ceil(etaMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s left` : `${seconds}s left`;
}

function resolutionOptionId(settings: VideoExportSettings, compositionWidth: number, compositionHeight: number): string {
  if (settings.width === compositionWidth && settings.height === compositionHeight) return 'composition';
  return RESOLUTION_PRESETS.find((preset) => preset.width === settings.width && preset.height === settings.height)?.id ?? 'composition';
}

export interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ExportDialog({ open, onClose }: ExportDialogProps) {
  const project = useChordStore((state) => state.document.project);
  const timeMs = useChordStore((state) => state.playback.timeMs);
  const exportJob = useChordStore((state) => state.exportJob);
  const { start, cancel } = useExport();

  const [kind, setKind] = useState<ExportKind>('video');
  const [video, setVideo] = useState<VideoExportSettings>(() => defaultExportSettings(project));
  const [audioFormat, setAudioFormat] = useState<AudioOnlyFormat>('m4a');
  const [audioQuality, setAudioQuality] = useState<ExportQuality>('high');

  const containerInfo = findContainer(video.container);
  const isBusy = exportJob.status === 'preparing' || exportJob.status === 'rendering' || exportJob.status === 'finalizing';
  const isDone = exportJob.status === 'done' && exportJob.outputPath !== null;

  const settings: ExportSettings = useMemo(() => {
    if (kind === 'audio') return { kind: 'audio', format: audioFormat, quality: audioQuality };
    if (kind === 'image') return { kind: 'image', timeMs };
    return video;
  }, [kind, video, audioFormat, audioQuality, timeMs]);

  const estimatedBytes = useMemo(() => {
    const durationS = Math.max(0, resolveTimelineEndMs(project) / 1000);
    if (settings.kind === 'video') {
      const videoBits = estimateBitrate(settings.width, settings.height, settings.fps, settings.quality);
      const audioBits = settings.includeAudio ? estimateAudioBitrate(settings.quality) : 0;
      return ((videoBits + audioBits) / 8) * durationS;
    }
    if (settings.kind === 'audio') {
      return (estimateAudioBitrate(settings.quality) / 8) * durationS;
    }
    return 0;
  }, [settings, project]);

  function updateContainer(container: ExportContainer): void {
    const info = findContainer(container);
    setVideo((current) => ({
      ...current,
      container,
      videoCodec: info?.videoCodecs.includes(current.videoCodec) ? current.videoCodec : info?.videoCodecs[0] ?? current.videoCodec,
      audioCodec: info?.audioCodecs.includes(current.audioCodec) ? current.audioCodec : info?.audioCodecs[0] ?? current.audioCodec,
    }));
  }

  function updateResolution(id: string): void {
    if (id === 'composition') {
      setVideo((current) => ({ ...current, width: project.composition.width, height: project.composition.height }));
      return;
    }
    const preset = RESOLUTION_PRESETS.find((entry) => entry.id === id);
    if (preset) setVideo((current) => ({ ...current, width: preset.width, height: preset.height }));
  }

  // Missing media never degrades an export silently: audio is dropped only on
  // an explicit choice, and a plain background only after confirmation.
  async function handleExport(): Promise<void> {
    const { media } = useChordStore.getState();
    let run = settings;
    const missing = missingExportMedia(project, media, run);
    if (missing.audio) {
      if (run.kind === 'audio') {
        await confirmChoice('Audio file missing', [{ value: 'ok', label: 'OK' }], 'There is no audio to export. Relink the audio file first.');
        return;
      }
      const choice = await confirmChoice(
        'Audio file missing',
        [{ value: 'continue', label: 'Export without audio', variant: 'danger' }, { value: 'cancel', label: 'Cancel' }],
        'Audio file missing — export without audio?',
      );
      if (choice !== 'continue') return;
      run = { ...video, includeAudio: false };
    }
    let allowMissingBackground = false;
    if (missingExportMedia(project, media, run).background) {
      const choice = await confirmChoice(
        'Background file missing',
        [{ value: 'continue', label: 'Export without background', variant: 'danger' }, { value: 'cancel', label: 'Cancel' }],
        'Background file missing — export with a plain background?',
      );
      if (choice !== 'continue') return;
      allowMissingBackground = true;
    }
    void start(run, { allowMissingBackground });
  }

  function handleClose(): void {
    if (isBusy) cancel();
    onClose();
  }

  const showActions = !isBusy;

  return (
    <Modal open={open} onClose={handleClose} size="sm"><Modal.Header><Modal.Title>Export</Modal.Title></Modal.Header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <SegmentedControl
          value={kind}
          onValueChange={(value) => {
            if (typeof value === 'string') setKind(value as ExportKind);
          }}
          fill
          label="Export kind"
        >
          <SegmentedControl.Label value="video">Video</SegmentedControl.Label>
          <SegmentedControl.Label value="audio">Audio</SegmentedControl.Label>
          <SegmentedControl.Label value="image">Image</SegmentedControl.Label>
        </SegmentedControl>

        {kind === 'video' ? (
          <div className="flex flex-col gap-3">
            <Field>
              <Field.Label>Container</Field.Label>
              <Select
                value={video.container}
                onValueChange={updateContainer}
              >
                {EXPORT_CONTAINERS.map((entry) => <Select.Option key={entry.id} value={entry.id}>{entry.label}</Select.Option>)}
              </Select>
            </Field>

            <Field>
              <Field.Label>Video codec</Field.Label>
              <Select
                value={video.videoCodec}
                onValueChange={(videoCodec) => setVideo((current) => ({ ...current, videoCodec }))}
              >
                {(containerInfo?.videoCodecs ?? []).map((codec) => <Select.Option key={codec} value={codec}>{VIDEO_CODEC_LABELS[codec]}</Select.Option>)}
              </Select>
            </Field>

            <Checkbox
              checked={video.includeAudio}
              onCheckedChange={(includeAudio) => setVideo((current) => ({ ...current, includeAudio }))}
              label="Include audio"
            />

            {video.includeAudio ? (
              <Field>
                <Field.Label>Audio codec</Field.Label>
                <Select
                  value={video.audioCodec}
                  onValueChange={(audioCodec) => setVideo((current) => ({ ...current, audioCodec }))}
                >
                  {(containerInfo?.audioCodecs ?? []).map((codec) => <Select.Option key={codec} value={codec}>{AUDIO_CODEC_LABELS[codec]}</Select.Option>)}
                </Select>
              </Field>
            ) : null}

            <Field>
              <Field.Label>Resolution</Field.Label>
              <Select
                value={resolutionOptionId(video, project.composition.width, project.composition.height)}
                onValueChange={updateResolution}
              >
                {[
                  {
                    value: 'composition',
                    label: `${COMPOSITION_PRESETS.find((preset) => preset.size.width === project.composition.width && preset.size.height === project.composition.height)?.label ?? 'Composition'} (${project.composition.width}×${project.composition.height})`,
                  },
                  ...RESOLUTION_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
                ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>

            <Field>
              <Field.Label>Frame rate</Field.Label>
              <Select
                value={String(video.fps)}
                onValueChange={(value) => setVideo((current) => ({ ...current, fps: Number(value) as FrameRate }))}
              >
                {FRAME_RATES.map((fps) => <Select.Option key={String(fps)} value={String(fps)}>{`${fps} fps`}</Select.Option>)}
              </Select>
            </Field>

            <Field>
              <Field.Label>Quality</Field.Label>
              <Select
                value={video.quality}
                onValueChange={(quality) => setVideo((current) => ({ ...current, quality }))}
              >
                {QUALITIES.map((quality) => <Select.Option key={quality} value={quality}>{QUALITY_LABELS[quality]}</Select.Option>)}
              </Select>
            </Field>
          </div>
        ) : null}

        {kind === 'audio' ? (
          <div className="flex flex-col gap-3">
            <Field>
              <Field.Label>Format</Field.Label>
              <Select
                value={audioFormat}
                onValueChange={setAudioFormat}
              >
                {AUDIO_FORMATS.map((format) => <Select.Option key={format} value={format}>{format.toUpperCase()}</Select.Option>)}
              </Select>
            </Field>
            <Field>
              <Field.Label>Quality</Field.Label>
              <Select
                value={audioQuality}
                onValueChange={setAudioQuality}
              >
                {QUALITIES.map((quality) => <Select.Option key={quality} value={quality}>{QUALITY_LABELS[quality]}</Select.Option>)}
              </Select>
            </Field>
          </div>
        ) : null}

        {kind === 'image' ? <div className="text-label-sm text-secondary">{`At ${(timeMs / 1000).toFixed(2)}s`}</div> : null}

        {kind !== 'image' ? (
          <div className="text-label-sm text-tertiary">{`Estimated size: ${formatBytes(estimatedBytes)}`}</div>
        ) : null}

        {isBusy ? (
          <div className="flex flex-col gap-2">
            <Progress value={exportJob.percent} label="Export progress" />
            <div className="flex items-center justify-between text-label-sm text-secondary">
              <span>{`${exportJob.status} · ${exportJob.percent}%`}</span>
              <span>{formatEta(exportJob.etaMs)}</span>
            </div>
            <Button variant="danger" onClick={() => cancel()}>Cancel</Button>
          </div>
        ) : isDone ? (
          <div className="flex items-center gap-2">
            <Button onClick={() => { const path = exportJob.outputPath; if (path) void window.lumachord?.revealPath(path); }}>
              Show in Finder
            </Button>
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        ) : null}

        {showActions && !isDone ? (
          <Button variant="primary" onClick={() => { void handleExport(); }}>Export</Button>
        ) : null}

        {exportJob.status === 'failed' && exportJob.error ? (
          <div className="text-label-sm text-error">{exportJob.error}</div>
        ) : null}
      </div>
    </Modal>
  );
}
