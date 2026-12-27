import { runMediaPlaybackCommand, type MediaPlaybackCommand } from '../../source/media-playback';
import { fitSourceToCanvas } from '../../source/source-transform';
import { currentSourceSlideIndex, slideshowImageElementKey, sourceSlideImages } from '../../source/slideshow';
import { flattenSourceNodes, mapSourceTreeById, normalizeSourceRotation, AUDIO_TRACKS, type AudioFilters, type AudioMonitoring, type AudioTrack, type ChromaKeyFilter, type SourceCrop, type SourceFilters, type StreamSource, type StreamTextStyle, createDefaultTextStyle } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, toRuntimeSource } from '../../source/source-runtime';
import { DEFAULT_AUDIO_FILTERS, DEFAULT_CHROMA_KEY, DEFAULT_SOURCE_CROP, DEFAULT_SOURCE_FILTERS, defaultTransform } from '../../shared/source-factory';
import type { UseSourcesParams } from './types';

/** Per-source property edits: transform, text, audio, filters, chroma key, crop and media playback controls. */
export function useSourceEditing(params: UseSourcesParams) {
  const {
    project, projectRef, allSources, setProjectValue, setActionError,
    videoElements, imageElements, mediaElements, runtimes,
  } = params;

  const isCurrentSourceProgram = (sourceId: string) => {
    const source = projectRef.current?.scenes
      .flatMap((scene) => flattenSourceNodes(scene.sources))
      .find((candidate) => getOriginSourceId(candidate) === sourceId);
    return source ? params.programSourceIds?.has(toRuntimeSource(source).id) === true : false;
  };

  const updateSource = (sourceId: string, update: (source: StreamSource) => StreamSource) => {
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => {
        const sources = mapSourceTreeById(scene.sources, sourceId, update);
        return sources.every((source, index) => source === scene.sources[index]) ? scene : { ...scene, sources };
      }),
    }));
  };

  const updateTextStyle = (sourceId: string, update: (style: StreamTextStyle) => StreamTextStyle) => updateSource(sourceId, (source) => source.kind === 'text'
    ? { ...source, textStyle: update(source.textStyle ?? createDefaultTextStyle()) }
    : source);

  const toggleSourceLock = (sourceId: string) => {
    updateSource(sourceId, (source) => ({ ...source, locked: !source.locked }));
  };

  const updateSourceTransform = (sourceId: string, key: keyof StreamSource['transform'], rawValue: string) => {
    const entered = Number(rawValue);
    if (!Number.isFinite(entered) || rawValue.trim() === '') return;
    const value = key === 'rotation'
      ? normalizeSourceRotation(entered)
      : key === 'x' || key === 'y'
        ? Math.max(-32768, Math.min(32768, Math.round(entered)))
        : Math.max(1, Math.min(32768, Math.round(entered)));
    updateSource(sourceId, (source) => ({ ...source, transform: { ...source.transform, [key]: value } }));
  };

  const fitSource = (source: StreamSource) => {
    if (!project) return;
    const video = videoElements.current.get(source.id);
    const slideshowImages = sourceSlideImages(source);
    const slideshowIndex = currentSourceSlideIndex(source);
    const imageKey = source.kind === 'slideshow' || source.kind === 'presentation'
      ? slideshowImageElementKey(source.id, slideshowImages, slideshowIndex)
      : source.id;
    const image = imageElements.current.get(imageKey);
    const sourceSize = {
      width: video?.videoWidth || image?.naturalWidth || source.transform.width,
      height: video?.videoHeight || image?.naturalHeight || source.transform.height,
    };
    const transform = fitSourceToCanvas(sourceSize, { width: project.output.baseWidth, height: project.output.baseHeight });
    updateSource(source.id, (current) => ({ ...current, transform: { ...transform, rotation: current.transform.rotation ?? 0 } }));
  };

  const centerSource = (source: StreamSource) => {
    if (!project) return;
    updateSource(source.id, (current) => ({
      ...current,
      transform: {
        ...current.transform,
        x: Math.round((project.output.baseWidth - current.transform.width) / 2),
        y: Math.round((project.output.baseHeight - current.transform.height) / 2),
      },
    }));
  };

  const resetSourceTransform = (source: StreamSource) => {
    if (!project) return;
    updateSource(source.id, (current) => ({ ...current, transform: defaultTransform(current.kind, project.output, current.mediaKind) }));
  };

  const stretchSource = (source: StreamSource) => {
    if (!project) return;
    updateSource(source.id, (current) => ({ ...current, transform: { ...current.transform, x: 0, y: 0, width: project.output.baseWidth, height: project.output.baseHeight } }));
  };

  const updateCaptureCursorMode = async (sourceId: string, cursorMode: StreamSource['cursorMode']) => {
    setActionError('');
    const track = runtimes.current.get(sourceId)?.getVideoTracks()[0];
    if (track?.readyState === 'live') {
      try {
        await track.applyConstraints({ cursor: cursorMode } as MediaTrackConstraints);
      } catch (error) {
        setActionError(`Cursor capture could not be changed: ${friendlyError(error)}`);
        return;
      }
    }
    updateSource(sourceId, (source) => ({ ...source, cursorMode }));
  };

  const updateSourceSettings = (sourceId: string, settings: Pick<StreamSource, 'volume' | 'muted'>) => {
    updateSource(sourceId, (source) => ({ ...source, ...settings }));
  };

  const updateSourceMonitoring = (sourceId: string, audioMonitoring: AudioMonitoring) => {
    updateSource(sourceId, (source) => ({ ...source, audioMonitoring }));
  };

  const updateSourceAudioTrack = (sourceId: string, track: AudioTrack, enabled: boolean) => {
    const source = allSources.find((item) => item.id === sourceId);
    if (!source) return;
    const tracks = new Set<AudioTrack>(source.audioTracks ?? [1]);
    if (enabled) tracks.add(track); else tracks.delete(track);
    const next: AudioTrack[] = [...tracks].sort((left, right) => left - right);
    updateSource(sourceId, (current) => ({ ...current, audioTracks: next }));
  };

  const updateSourceAudio = (sourceId: string, patch: Partial<Pick<StreamSource, 'volume' | 'muted' | 'balance' | 'audioMonitoring' | 'audioTracks'>>) => {
    const source = allSources.find((item) => item.id === sourceId);
    if (!source) return;
    if (patch.volume !== undefined || patch.muted !== undefined) {
      updateSourceSettings(sourceId, { volume: patch.volume ?? source.volume, muted: patch.muted ?? source.muted });
    }
    if (patch.audioMonitoring !== undefined) updateSourceMonitoring(sourceId, patch.audioMonitoring);
    if (patch.audioTracks !== undefined) {
      const current = new Set(source.audioTracks ?? [1]);
      const next = new Set(patch.audioTracks);
      for (const track of AUDIO_TRACKS) {
        if (current.has(track) !== next.has(track)) updateSourceAudioTrack(sourceId, track, next.has(track));
      }
    }
    if (patch.balance !== undefined) {
      const balance = patch.balance;
      updateSource(sourceId, (current) => ({ ...current, balance }));
    }
  };

  const updateBrowserAudio = (sourceId: string, enabled: boolean) => {
    setActionError('');
    updateSource(sourceId, (source) => ({ ...source, browserAudioEnabled: enabled }));
  };

  const updateSourceFilters = (sourceId: string, filters: Partial<SourceFilters>) => {
    updateSource(sourceId, (source) => ({ ...source, filters: { ...DEFAULT_SOURCE_FILTERS, ...source.filters, ...filters } }));
  };

  const updateSourceChromaKey = (sourceId: string, chromaKey: Partial<ChromaKeyFilter>) => {
    updateSource(sourceId, (source) => ({ ...source, chromaKey: { ...DEFAULT_CHROMA_KEY, ...source.chromaKey, ...chromaKey } }));
  };

  const updateSourceCrop = (sourceId: string, crop: Partial<SourceCrop>) => {
    updateSource(sourceId, (source) => ({ ...source, crop: { ...DEFAULT_SOURCE_CROP, ...source.crop, ...crop } }));
  };

  const updateSourceAudioFilters = (sourceId: string, filters: Partial<AudioFilters>) => {
    const source = allSources.find((item) => item.id === sourceId);
    const nextFilters = { ...DEFAULT_AUDIO_FILTERS, ...source?.audioFilters, ...filters };
    if ('noiseGateOpenThresholdDb' in filters && nextFilters.noiseGateCloseThresholdDb > nextFilters.noiseGateOpenThresholdDb) {
      nextFilters.noiseGateCloseThresholdDb = nextFilters.noiseGateOpenThresholdDb;
    }
    if ('noiseGateCloseThresholdDb' in filters && nextFilters.noiseGateCloseThresholdDb > nextFilters.noiseGateOpenThresholdDb) {
      nextFilters.noiseGateOpenThresholdDb = nextFilters.noiseGateCloseThresholdDb;
    }
    updateSource(sourceId, (current) => ({ ...current, audioFilters: nextFilters }));
  };

  const controlMediaPlayback = (sourceId: string, command: MediaPlaybackCommand) => {
    const source = allSources.find((candidate) => candidate.id === sourceId);
    if (source?.kind === 'online-video') { params.controlOnlineVideo(toRuntimeSource(source).id, { type: command }); return; }
    const element = mediaElements.current.get(sourceId);
    if (!element) return;
    if (command !== 'stop' && !isCurrentSourceProgram(sourceId)) { element.pause(); return; }
    void runMediaPlaybackCommand(element, command, setActionError);
  };

  const toggleMediaPlayback = (sourceId: string) => controlMediaPlayback(sourceId, 'toggle');
  const restartMediaPlayback = (sourceId: string) => controlMediaPlayback(sourceId, 'restart');
  const stopMediaPlayback = (sourceId: string) => controlMediaPlayback(sourceId, 'stop');

  return {
    updateSource, updateTextStyle, toggleSourceLock, updateSourceTransform, fitSource, centerSource, resetSourceTransform, stretchSource,
    updateCaptureCursorMode, updateSourceSettings, updateSourceMonitoring, updateSourceAudioTrack, updateSourceAudio, updateBrowserAudio,
    updateSourceFilters, updateSourceChromaKey, updateSourceCrop, updateSourceAudioFilters,
    toggleMediaPlayback, restartMediaPlayback, stopMediaPlayback,
  };
}
