/** Shared argument validators for the Stream IPC surface. Each throws the given user-facing message. */
import {
  YOUTUBE_DESCRIPTION_LENGTH, YOUTUBE_LATENCIES, YOUTUBE_TAGS_LENGTH, YOUTUBE_TITLE_LENGTH, youtubeTagsLength, ZOOM_AGENDA_LENGTH, ZOOM_ARRIVALS, ZOOM_AUDIO,
  ZOOM_MAX_DURATION_MINUTES, ZOOM_MAX_OCCURRENCES, ZOOM_PASSCODE_LENGTH, ZOOM_REGISTRATIONS, ZOOM_REPEATS, ZOOM_SERIES_ENDS, ZOOM_TOPIC_LENGTH,
  type YouTubeStreamDraft, type YouTubeStreamPart, type ZoomMeetingSetup, type ZoomMeetingUpdate,
} from '@lumacast/stream-model';
import { isAudioTrack, isStreamKeyDestination, isVideoEncoderFamily, MAX_CUSTOM_STREAM_SERVER_LENGTH, supportsVideoRateControl, type AudioTrack, type RecordingOutputSettings, type StreamOutputSettings, type StreamProject, type StreamServiceSettings } from '@lumacast/stream-model';

export const MAX_ID_LENGTH = 128;
export const MAX_SOURCE_ID_LENGTH = 256;

export function requireId(value: unknown, message: string, maxLength = MAX_ID_LENGTH): string {
  if (typeof value !== 'string' || value.length > maxLength) throw new Error(message);
  return value;
}

export function requireBoolean(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') throw new Error(message);
  return value;
}

export function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], message: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(message);
  return value as T;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error(message);
  return value;
}

function requireIntegerInRange(value: unknown, min: number, max: number, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(message);
  return value;
}

function requireBoundedString(value: unknown, maxLength: number, message: string): string {
  if (typeof value !== 'string' || value.length > maxLength) throw new Error(message);
  return value;
}

function requireVideoEncoding(raw: Record<string, unknown>, message: string) {
  const encoder = raw.encoder;
  if (!isVideoEncoderFamily(encoder)) throw new Error(message);
  const rateControl = requireOneOf(raw.rateControl, ['cbr', 'pc_vbr', 'u_vbr', 'quality'] as const, message);
  if (!supportsVideoRateControl(encoder, rateControl)) throw new Error(message);
  const frameRate = raw.frameRate;
  if (typeof frameRate !== 'number' || !Number.isFinite(frameRate) || frameRate < 1 || frameRate > 240) throw new Error(message);
  return {
    encoder,
    rateControl,
    frameRate,
    encoderQuality: requireIntegerInRange(raw.encoderQuality, 0, 100, message),
    hardwareEncoding: requireBoolean(raw.hardwareEncoding, message),
    keyframeIntervalSeconds: requireIntegerInRange(raw.keyframeIntervalSeconds, 1, 10, message),
  };
}

/** Decodes the renderer's streaming output settings into a fresh object holding only the known fields. */
export function decodeStreamOutputSettings(value: unknown): StreamOutputSettings {
  const message = 'The streaming output settings are outside the supported range.';
  const raw = requireRecord(value, message);
  const width = requireIntegerInRange(raw.width, 320, 7680, message);
  const height = requireIntegerInRange(raw.height, 240, 4320, message);
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error(message);
  return {
    width,
    height,
    videoBitrateKbps: requireIntegerInRange(raw.videoBitrateKbps, 250, 50000, message),
    audioBitrateKbps: requireIntegerInRange(raw.audioBitrateKbps, 32, 320, message),
    ...requireVideoEncoding(raw, message),
  };
}

/** Decodes the renderer's recording output settings into a fresh object holding only the known fields. */
export function decodeRecordingOutputSettings(value: unknown): RecordingOutputSettings {
  const message = 'Recording output settings are outside the supported range.';
  const raw = requireRecord(value, message);
  const tracks = raw.audioTracks;
  if (!Array.isArray(tracks) || tracks.length > 6 || !tracks.every(isAudioTrack) || new Set(tracks).size !== tracks.length) throw new Error(message);
  return {
    container: requireOneOf(raw.container, ['webm', 'mkv', 'mp4'] as const, message),
    videoBitrateKbps: requireIntegerInRange(raw.videoBitrateKbps, 500, 50000, message),
    audioBitrateKbps: requireIntegerInRange(raw.audioBitrateKbps, 32, 320, message),
    audioTracks: [...tracks] as AudioTrack[],
    ...requireVideoEncoding(raw, message),
  };
}

function requireStrings(value: unknown, maxItems: number, maxLength: number, message: string): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(message);
  return value.map((item) => requireBoundedString(item, maxLength, message));
}

export function decodeYouTubeStreamDraft(value: unknown): YouTubeStreamDraft {
  const message = 'The YouTube stream details are invalid.';
  const raw = requireRecord(value, message);
  const tags = requireStrings(raw.tags, 250, YOUTUBE_TAGS_LENGTH, message);
  if (youtubeTagsLength(tags) > YOUTUBE_TAGS_LENGTH) throw new Error(message);
  return {
    title: requireBoundedString(raw.title, YOUTUBE_TITLE_LENGTH, message),
    description: requireBoundedString(raw.description, YOUTUBE_DESCRIPTION_LENGTH, message),
    scheduledStartTime: requireBoundedString(raw.scheduledStartTime, 64, message),
    privacy: requireOneOf(raw.privacy, ['public', 'unlisted', 'private'] as const, message),
    madeForKids: raw.madeForKids === null ? null : requireBoolean(raw.madeForKids, message),
    thumbnailId: requireId(raw.thumbnailId, message),
    categoryId: requireId(raw.categoryId, message),
    playlistId: requireId(raw.playlistId, message),
    tags,
    language: requireBoundedString(raw.language, 35, message),
    paidPromotion: requireBoolean(raw.paidPromotion, message),
    alteredContent: requireBoolean(raw.alteredContent, message),
    latency: requireOneOf(raw.latency, YOUTUBE_LATENCIES, message),
    rewind: requireBoolean(raw.rewind, message),
    embedding: requireBoolean(raw.embedding, message),
    autoStart: requireBoolean(raw.autoStart, message),
    autoStop: requireBoolean(raw.autoStop, message),
  };
}

export function decodeYouTubeStreamParts(value: unknown): YouTubeStreamPart[] {
  const message = 'The YouTube stream details are invalid.';
  if (!Array.isArray(value) || value.length > 3) throw new Error(message);
  return value.map((part) => requireOneOf(part, ['details', 'thumbnail', 'playlist'] as const, message));
}

export function decodeZoomMeetingSetup(value: unknown): ZoomMeetingSetup {
  const message = 'The Zoom meeting details are invalid.';
  const raw = requireRecord(value, message);
  if (!Array.isArray(raw.weekdays) || raw.weekdays.length > 7) throw new Error(message);
  return {
    topic: requireBoundedString(raw.topic, ZOOM_TOPIC_LENGTH, message),
    agenda: requireBoundedString(raw.agenda, ZOOM_AGENDA_LENGTH, message),
    startTime: requireBoundedString(raw.startTime, 16, message),
    durationMinutes: requireIntegerInRange(raw.durationMinutes, 1, ZOOM_MAX_DURATION_MINUTES, message),
    timeZone: requireBoundedString(raw.timeZone, 64, message),
    repeat: requireOneOf(raw.repeat, ZOOM_REPEATS, message),
    repeatInterval: requireIntegerInRange(raw.repeatInterval, 1, 99, message),
    weekdays: raw.weekdays.map((day) => requireIntegerInRange(day, 0, 6, message)),
    monthlyWeek: requireIntegerInRange(raw.monthlyWeek, -1, 4, message),
    ends: requireOneOf(raw.ends, ZOOM_SERIES_ENDS, message),
    endDate: requireBoundedString(raw.endDate, 10, message),
    endCount: requireIntegerInRange(raw.endCount, 1, ZOOM_MAX_OCCURRENCES, message),
    passcode: requireBoundedString(raw.passcode, ZOOM_PASSCODE_LENGTH, message),
    arrival: requireOneOf(raw.arrival, ZOOM_ARRIVALS, message),
    signedInOnly: requireBoolean(raw.signedInOnly, message),
    registration: requireOneOf(raw.registration, ZOOM_REGISTRATIONS, message),
    alternativeHosts: requireStrings(raw.alternativeHosts, 50, 254, message),
    muteOnEntry: requireBoolean(raw.muteOnEntry, message),
    participantVideo: requireBoolean(raw.participantVideo, message),
    audio: requireOneOf(raw.audio, ZOOM_AUDIO, message),
    cloudRecording: requireBoolean(raw.cloudRecording, message),
    keepChat: requireBoolean(raw.keepChat, message),
  };
}

export function decodeZoomMeetingUpdate(value: unknown): ZoomMeetingUpdate {
  const message = 'The Zoom meeting details are invalid.';
  const raw = requireRecord(value, message);
  const occurrenceId = raw.occurrenceId;
  if (occurrenceId !== null && (typeof occurrenceId !== 'string' || !/^\d{1,20}$/.test(occurrenceId))) throw new Error(message);
  return { setup: decodeZoomMeetingSetup(raw.setup), previous: decodeZoomMeetingSetup(raw.previous), occurrenceId };
}

/** A remembered setup from an older or damaged file is dropped, not repaired: the next one starts fresh. */
export function decodeRemembered<T>(value: unknown, decode: (value: unknown) => T): T | null {
  if (value === null || value === undefined) return null;
  try { return decode(value); } catch { return null; }
}

/** Decodes service settings strictly; the store still clamps and normalises what it persists. */
export function decodeStreamServiceSettingsPayload(value: unknown): StreamServiceSettings {
  const message = 'The streaming service settings are invalid.';
  const raw = requireRecord(value, message);
  const youtube = requireRecord(raw.youtube, message);
  const zoom = requireRecord(raw.zoom, message);
  const rawKeys = requireRecord(raw.streamKeys, message);
  const streamKeys: Record<string, string> = {};
  const entries = Object.entries(rawKeys);
  if (entries.length > 6 || entries.filter(([key]) => key.startsWith('custom:')).length > 1) throw new Error(message);
  for (const [destination, key] of entries) {
    if (!isStreamKeyDestination(destination)) throw new Error(message);
    streamKeys[destination] = requireBoundedString(key, 512, message);
  }
  const streamKeyDestination = requireBoundedString(raw.streamKeyDestination, 2055, message);
  if (streamKeyDestination && !isStreamKeyDestination(streamKeyDestination)) throw new Error(message);
  return {
    service: requireOneOf(raw.service, ['youtube', 'twitch', 'kick', 'facebook', 'custom'] as const, message),
    serverId: requireBoundedString(raw.serverId, MAX_ID_LENGTH, message),
    customServer: requireBoundedString(raw.customServer, MAX_CUSTOM_STREAM_SERVER_LENGTH, message),
    streamKey: requireBoundedString(raw.streamKey, 512, message),
    streamKeyDestination,
    streamKeys,
    legacyKeyNeedsReentry: requireBoolean(raw.legacyKeyNeedsReentry, message),
    youtube: {
      title: requireBoundedString(youtube.title, 100, message),
      description: requireBoundedString(youtube.description, 5000, message),
      privacy: requireOneOf(youtube.privacy, ['public', 'unlisted', 'private'] as const, message),
      broadcastId: requireBoundedString(youtube.broadcastId, MAX_ID_LENGTH, message),
      scheduledStartTime: requireBoundedString(youtube.scheduledStartTime, 64, message),
      lastStream: youtube.lastStream === null ? null : decodeYouTubeStreamDraft(youtube.lastStream),
    },
    zoom: {
      selectedMeetingId: requireBoundedString(zoom.selectedMeetingId, 32, message),
      topic: requireBoundedString(zoom.topic, 200, message),
      startTime: requireBoundedString(zoom.startTime, 64, message),
      durationMinutes: requireIntegerInRange(zoom.durationMinutes, 1, 1440, message),
      lastMeeting: zoom.lastMeeting === null ? null : decodeZoomMeetingSetup(zoom.lastMeeting),
    },
  };
}

const MAX_PROJECT_JSON_CHARS = 40 * 1024 * 1024;

/**
 * Gate for a project object arriving over IPC: a plain record with the expected
 * top-level shape and a bounded serialized size. Field-level decoding stays in
 * `project-decoder`, which the store runs next.
 */
export function requireProjectPayload(value: unknown): StreamProject {
  const message = 'The project data is invalid.';
  const raw = requireRecord(value, message);
  if (typeof raw.version !== 'number' || !Array.isArray(raw.scenes) || !isPlainRecord(raw.output) || typeof raw.activeSceneId !== 'string') throw new Error(message);
  let size: number;
  try { size = JSON.stringify(raw).length; } catch { throw new Error(message); }
  if (size > MAX_PROJECT_JSON_CHARS) throw new Error('The project data is too large.');
  return raw as unknown as StreamProject;
}
