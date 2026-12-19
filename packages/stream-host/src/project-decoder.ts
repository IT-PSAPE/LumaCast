import { defaultVideoEncoderForPlatform, isVideoEncoderAvailableOnPlatform, type StreamPlatform, DEFAULT_STREAM_GLOBAL_HOTKEYS, defaultStreamGlobalHotkeysForPlatform, isAudioTrack, isVideoEncoderFamily, normalizeAudioTracks, supportsVideoRateControl, type RecordingContainer, type StreamPlaylist, type StreamProject, type StreamScene, MAX_PLAYLISTS, MAX_PLAYLIST_ICON_LENGTH, MAX_PLAYLIST_NAME_LENGTH, type VideoEncoderFamily, type VideoRateControlMode, flattenSourceNodes, getSceneReferenceValidationError } from '@lumacast/stream-model';
import { VIDEO_RATE_CONTROLS, finiteNumber, isAudioTrackList, isRecord } from './project-validation';
import { decodeSource } from './source-decoder';

export function resolvePlatformEncoding(platform: StreamPlatform, encoderValue: unknown, rateControlValue: unknown): { encoder: VideoEncoderFamily; rateControl: VideoRateControlMode } {
  const requestedRateControl = VIDEO_RATE_CONTROLS.has(rateControlValue as VideoRateControlMode) ? rateControlValue as VideoRateControlMode : 'cbr';
  if (isVideoEncoderFamily(encoderValue) && isVideoEncoderAvailableOnPlatform(platform, encoderValue)) {
    return { encoder: encoderValue, rateControl: requestedRateControl };
  }
  const encoder = defaultVideoEncoderForPlatform(platform);
  return { encoder, rateControl: supportsVideoRateControl(encoder, requestedRateControl) ? requestedRateControl : 'cbr' };
}

export function decodeProject(value: unknown, platform: StreamPlatform): StreamProject {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.output)) throw new Error('This Stream project is not supported.');
  const defaultEncoder = defaultVideoEncoderForPlatform(platform);
  const baseWidth = value.output.baseWidth === undefined ? value.output.width : value.output.baseWidth;
  const baseHeight = value.output.baseHeight === undefined ? value.output.height : value.output.baseHeight;
  if (!finiteNumber(baseWidth, 320, 16384) || !finiteNumber(baseHeight, 180, 16384)
    || !finiteNumber(value.output.width, 320, 16384) || !finiteNumber(value.output.height, 180, 16384)
    || !finiteNumber(value.output.frameRate, 1, 240)
    || (value.output.streamVideoBitrateKbps !== undefined && (!Number.isInteger(value.output.streamVideoBitrateKbps) || !finiteNumber(value.output.streamVideoBitrateKbps, 250, 50000)))
    || (value.output.streamAudioBitrateKbps !== undefined && (!Number.isInteger(value.output.streamAudioBitrateKbps) || !finiteNumber(value.output.streamAudioBitrateKbps, 32, 320)))
    || (value.output.streamAudioTrack !== undefined && !isAudioTrack(value.output.streamAudioTrack))
    || (value.output.recordingAudioTracks !== undefined && !isAudioTrackList(value.output.recordingAudioTracks))
    || (value.output.streamRateControl !== undefined && !VIDEO_RATE_CONTROLS.has(value.output.streamRateControl as VideoRateControlMode))
    || (value.output.streamVideoEncoder !== undefined && !isVideoEncoderFamily(value.output.streamVideoEncoder))
    || !supportsVideoRateControl(
      isVideoEncoderFamily(value.output.streamVideoEncoder) ? value.output.streamVideoEncoder : defaultEncoder,
      VIDEO_RATE_CONTROLS.has(value.output.streamRateControl as VideoRateControlMode) ? value.output.streamRateControl as VideoRateControlMode : 'cbr',
    )
    || (value.output.streamEncoderQuality !== undefined && (!Number.isInteger(value.output.streamEncoderQuality) || !finiteNumber(value.output.streamEncoderQuality, 0, 100)))
    || (value.output.streamHardwareEncoding !== undefined && typeof value.output.streamHardwareEncoding !== 'boolean')
    || (value.output.streamKeyframeIntervalSeconds !== undefined && (!Number.isInteger(value.output.streamKeyframeIntervalSeconds) || !finiteNumber(value.output.streamKeyframeIntervalSeconds, 1, 10)))
    || (value.output.recordingVideoBitrateKbps !== undefined && (!Number.isInteger(value.output.recordingVideoBitrateKbps) || !finiteNumber(value.output.recordingVideoBitrateKbps, 500, 50000)))
    || (value.output.recordingAudioBitrateKbps !== undefined && (!Number.isInteger(value.output.recordingAudioBitrateKbps) || !finiteNumber(value.output.recordingAudioBitrateKbps, 32, 320)))
    || (value.output.recordingContainer !== undefined && !['webm', 'mkv', 'mp4'].includes(String(value.output.recordingContainer)))
    || (value.output.recordingRateControl !== undefined && !VIDEO_RATE_CONTROLS.has(value.output.recordingRateControl as VideoRateControlMode))
    || (value.output.recordingVideoEncoder !== undefined && !isVideoEncoderFamily(value.output.recordingVideoEncoder))
    || !supportsVideoRateControl(
      isVideoEncoderFamily(value.output.recordingVideoEncoder) ? value.output.recordingVideoEncoder : defaultEncoder,
      VIDEO_RATE_CONTROLS.has(value.output.recordingRateControl as VideoRateControlMode) ? value.output.recordingRateControl as VideoRateControlMode : 'cbr',
    )
    || (value.output.recordingEncoderQuality !== undefined && (!Number.isInteger(value.output.recordingEncoderQuality) || !finiteNumber(value.output.recordingEncoderQuality, 0, 100)))
    || (value.output.recordingHardwareEncoding !== undefined && typeof value.output.recordingHardwareEncoding !== 'boolean')
    || (value.output.recordingKeyframeIntervalSeconds !== undefined && (!Number.isInteger(value.output.recordingKeyframeIntervalSeconds) || !finiteNumber(value.output.recordingKeyframeIntervalSeconds, 1, 10)))) {
    throw new Error('Project contains invalid video settings.');
  }
  if (typeof value.studioMode !== 'boolean' || typeof value.activeSceneId !== 'string' || typeof value.liveSceneId !== 'string'
    || !Array.isArray(value.scenes) || value.scenes.length === 0 || value.scenes.length > 1000) throw new Error('Project contains invalid scenes.');

  const scenes: StreamScene[] = value.scenes.map((sceneValue): StreamScene => {
    if (!isRecord(sceneValue) || typeof sceneValue.id !== 'string' || sceneValue.id.length > 128
      || typeof sceneValue.name !== 'string' || sceneValue.name.length > 120 || !Array.isArray(sceneValue.sources)
      || sceneValue.sources.length > 10000) throw new Error('Project contains an invalid scene.');
    return { id: sceneValue.id, name: sceneValue.name, sources: sceneValue.sources.map((source) => decodeSource(source)) };
  });
  const sceneIds = new Set(scenes.map((scene) => scene.id));
  const referenceValidation = getSceneReferenceValidationError(scenes);
  if (referenceValidation) throw new Error(referenceValidation);
  const sourceIds = scenes.flatMap((scene) => flattenSourceNodes(scene.sources).map((source) => source.id));
  const sourceIdSet = new Set(sourceIds);
  if (sceneIds.size !== scenes.length || !sceneIds.has(value.activeSceneId) || !sceneIds.has(value.liveSceneId)) {
    throw new Error('Project refers to a scene that does not exist.');
  }
  if (sourceIdSet.size !== sourceIds.length) throw new Error('Project contains duplicate source IDs.');
  const hotkeysValue = value.hotkeys;
  if (hotkeysValue !== undefined && (!isRecord(hotkeysValue)
    || ['toggleStreaming', 'toggleRecording', 'toggleReplayBuffer', 'saveReplay'].some((key) => {
      const accelerator = hotkeysValue[key];
      return typeof accelerator !== 'string' || accelerator.length > 64 || /[\u0000-\u001f\u007f]/.test(accelerator);
    }))) throw new Error('Project contains invalid global hotkeys.');
  const legacyDefaults = (platform === 'linux' || platform === 'win32') && isRecord(hotkeysValue)
    && Object.entries(DEFAULT_STREAM_GLOBAL_HOTKEYS).every(([action, accelerator]) => hotkeysValue[action] === accelerator);
  const hotkeys = legacyDefaults ? defaultStreamGlobalHotkeysForPlatform(platform) : isRecord(hotkeysValue) ? {
    toggleStreaming: hotkeysValue.toggleStreaming as string,
    toggleRecording: hotkeysValue.toggleRecording as string,
    toggleReplayBuffer: hotkeysValue.toggleReplayBuffer as string,
    saveReplay: hotkeysValue.saveReplay as string,
  } : defaultStreamGlobalHotkeysForPlatform(platform);
  const sceneSwitchHotkeysValue = value.sceneSwitchHotkeys;
  if (sceneSwitchHotkeysValue !== undefined && (!isRecord(sceneSwitchHotkeysValue)
    || Object.entries(sceneSwitchHotkeysValue).some(([sceneId, accelerator]) => !sceneIds.has(sceneId)
      || typeof accelerator !== 'string' || accelerator.length > 64 || /[\u0000-\u001f\u007f]/.test(accelerator)))) {
    throw new Error('Project contains invalid scene switch hotkeys.');
  }
  const sceneSwitchHotkeys = isRecord(sceneSwitchHotkeysValue)
    ? Object.fromEntries(Object.entries(sceneSwitchHotkeysValue) as Array<[string, string]>)
    : {};
  const sourceVisibilityHotkeysValue = value.sourceVisibilityHotkeys;
  if (sourceVisibilityHotkeysValue !== undefined && (!isRecord(sourceVisibilityHotkeysValue)
    || Object.entries(sourceVisibilityHotkeysValue).some(([sourceId, accelerator]) => !sourceIdSet.has(sourceId)
      || typeof accelerator !== 'string' || accelerator.length > 64 || /[\u0000-\u001f\u007f]/.test(accelerator)))) {
    throw new Error('Project contains invalid source visibility hotkeys.');
  }
  const sourceVisibilityHotkeys = isRecord(sourceVisibilityHotkeysValue)
    ? Object.fromEntries(Object.entries(sourceVisibilityHotkeysValue) as Array<[string, string]>)
    : {};
  const playlistsValue = value.playlists;
  const activePlaylistIdValue = value.activePlaylistId;
  if (playlistsValue === undefined ? activePlaylistIdValue !== undefined : (!Array.isArray(playlistsValue)
    || playlistsValue.length === 0 || playlistsValue.length > MAX_PLAYLISTS || typeof activePlaylistIdValue !== 'string')) {
    throw new Error('Project contains invalid playlists.');
  }
  const playlists = playlistsValue === undefined ? undefined : (playlistsValue as unknown[]).map((playlistValue): StreamPlaylist => {
    if (!isRecord(playlistValue) || typeof playlistValue.id !== 'string' || playlistValue.id.length === 0 || playlistValue.id.length > 128
      || typeof playlistValue.name !== 'string' || playlistValue.name.length > MAX_PLAYLIST_NAME_LENGTH
      || !Array.isArray(playlistValue.sceneIds) || playlistValue.sceneIds.length > 1000
      || playlistValue.sceneIds.some((sceneId) => typeof sceneId !== 'string' || !sceneIds.has(sceneId))
      || new Set(playlistValue.sceneIds).size !== playlistValue.sceneIds.length) throw new Error('Project contains an invalid playlist.');
    // The icon is cosmetic: anything that is not a usable name is dropped rather than failing the file.
    const icon = typeof playlistValue.icon === 'string' && playlistValue.icon.length > 0 && playlistValue.icon.length <= MAX_PLAYLIST_ICON_LENGTH ? playlistValue.icon : undefined;
    return { id: playlistValue.id, name: playlistValue.name, ...(icon ? { icon } : {}), sceneIds: [...playlistValue.sceneIds] as string[] };
  });
  if (playlists && (new Set(playlists.map((playlist) => playlist.id)).size !== playlists.length
    || !playlists.some((playlist) => playlist.id === activePlaylistIdValue))) {
    throw new Error('Project refers to a playlist that does not exist.');
  }
  // A project saved on another platform may name an encoder family that does not exist here
  // (Media Foundation on macOS, VideoToolbox on Windows). Fall back to this platform's default
  // and keep the rate control only when the replacement supports it.
  const streamEncoding = resolvePlatformEncoding(platform, value.output.streamVideoEncoder, value.output.streamRateControl);
  const recordingEncoding = resolvePlatformEncoding(platform, value.output.recordingVideoEncoder, value.output.recordingRateControl);
  return {
    version: 1,
    output: {
      baseWidth,
      baseHeight,
      width: value.output.width,
      height: value.output.height,
      frameRate: value.output.frameRate,
      streamVideoBitrateKbps: typeof value.output.streamVideoBitrateKbps === 'number' ? value.output.streamVideoBitrateKbps : 6000,
      streamAudioBitrateKbps: typeof value.output.streamAudioBitrateKbps === 'number' ? value.output.streamAudioBitrateKbps : 160,
      streamAudioTrack: isAudioTrack(value.output.streamAudioTrack) ? value.output.streamAudioTrack : 1,
      streamRateControl: streamEncoding.rateControl,
      streamVideoEncoder: streamEncoding.encoder,
      streamEncoderQuality: typeof value.output.streamEncoderQuality === 'number' ? value.output.streamEncoderQuality : 60,
      streamHardwareEncoding: value.output.streamHardwareEncoding === true,
      streamKeyframeIntervalSeconds: typeof value.output.streamKeyframeIntervalSeconds === 'number' ? value.output.streamKeyframeIntervalSeconds : 2,
      recordingVideoBitrateKbps: typeof value.output.recordingVideoBitrateKbps === 'number' ? value.output.recordingVideoBitrateKbps : 8000,
      recordingAudioBitrateKbps: typeof value.output.recordingAudioBitrateKbps === 'number' ? value.output.recordingAudioBitrateKbps : 160,
      recordingAudioTracks: value.output.recordingAudioTracks === undefined ? [1] : normalizeAudioTracks(value.output.recordingAudioTracks),
      recordingContainer: (value.output.recordingContainer === 'mkv' || value.output.recordingContainer === 'mp4' ? value.output.recordingContainer : 'webm') as RecordingContainer,
      recordingRateControl: recordingEncoding.rateControl,
      recordingVideoEncoder: recordingEncoding.encoder,
      recordingEncoderQuality: typeof value.output.recordingEncoderQuality === 'number' ? value.output.recordingEncoderQuality : 60,
      recordingHardwareEncoding: value.output.recordingHardwareEncoding === true,
      recordingKeyframeIntervalSeconds: typeof value.output.recordingKeyframeIntervalSeconds === 'number' ? value.output.recordingKeyframeIntervalSeconds : 2,
    },
    studioMode: value.studioMode,
    activeSceneId: value.activeSceneId,
    liveSceneId: value.liveSceneId,
    hotkeys,
    sceneSwitchHotkeys,
    sourceVisibilityHotkeys,
    scenes,
    ...(playlists ? { playlists, activePlaylistId: activePlaylistIdValue as string } : {}),
  };
}
