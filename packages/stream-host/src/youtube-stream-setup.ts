/** Turns a stream setup into YouTube Data API bodies and back. No requests here. */
import { createDefaultYouTubeStreamDraft, YOUTUBE_LATENCIES, YOUTUBE_TAGS_LENGTH, youtubeTagsLength, type YouTubePrivacy, type YouTubeStreamDraft } from '@lumacast/stream-model';

export interface YouTubeBroadcastResource {
  id?: string;
  snippet?: {
    title?: string;
    description?: string;
    scheduledStartTime?: string;
    thumbnails?: { default?: { url?: string }; medium?: { url?: string }; high?: { url?: string } };
  };
  status?: { lifeCycleStatus?: string; privacyStatus?: string; selfDeclaredMadeForKids?: boolean };
  contentDetails?: {
    boundStreamId?: string;
    enableAutoStart?: boolean;
    enableAutoStop?: boolean;
    enableDvr?: boolean;
    enableEmbed?: boolean;
    latencyPreference?: string;
    closedCaptionsType?: string;
    monitorStream?: { enableMonitorStream?: boolean; broadcastStreamDelayMs?: number };
  };
}

/** The writable half of a video. An update clears what it leaves out, so everything read here is sent back. */
export interface YouTubeVideoDetailsResource {
  id?: string;
  snippet?: { title?: string; description?: string; categoryId?: string; tags?: string[]; defaultLanguage?: string; defaultAudioLanguage?: string };
  status?: {
    privacyStatus?: string;
    license?: string;
    embeddable?: boolean;
    publicStatsViewable?: boolean;
    publishAt?: string;
    selfDeclaredMadeForKids?: boolean;
    containsSyntheticMedia?: boolean;
  };
  paidProductPlacementDetails?: { hasPaidProductPlacement?: boolean };
}

const STARTED_STATES = new Set(['testStarting', 'testing', 'liveStarting', 'live', 'complete', 'revoked']);

export function hasStarted(broadcast: YouTubeBroadcastResource): boolean {
  return STARTED_STATES.has(broadcast.status?.lifeCycleStatus ?? '');
}

export function readPrivacy(value: string | undefined): YouTubePrivacy {
  return value === 'public' || value === 'private' ? value : 'unlisted';
}

function checkText(draft: YouTubeStreamDraft): { title: string; description: string } {
  const title = draft.title.trim();
  const description = draft.description.trim();
  if (!title || title.length > 100) throw new Error('Enter a stream title between 1 and 100 characters.');
  if (description.length > 5000) throw new Error('The stream description is too long.');
  if (draft.madeForKids === null) throw new Error('Say whether this stream is made for kids.');
  if (youtubeTagsLength(draft.tags) > YOUTUBE_TAGS_LENGTH) throw new Error('The stream has too many tags.');
  return { title, description };
}

function checkStart(value: string): string {
  const start = Date.parse(value);
  if (!Number.isFinite(start) || start < Date.now() - 60_000) throw new Error('Choose a valid stream start time in the future.');
  return new Date(start).toISOString();
}

export function createBroadcastBody(draft: YouTubeStreamDraft): Record<string, unknown> {
  const { title, description } = checkText(draft);
  return {
    snippet: { title, description, scheduledStartTime: checkStart(draft.scheduledStartTime) },
    status: { privacyStatus: draft.privacy, selfDeclaredMadeForKids: draft.madeForKids },
    contentDetails: {
      enableAutoStart: draft.autoStart,
      enableAutoStop: draft.autoStop,
      enableDvr: draft.rewind,
      enableEmbed: draft.embedding,
      latencyPreference: draft.latency,
      monitorStream: { enableMonitorStream: false },
    },
  };
}

/** YouTube refuses to change the start time, latency and auto start once a stream has started, so those go back as they are. */
export function updateBroadcastBody(current: YouTubeBroadcastResource, draft: YouTubeStreamDraft): Record<string, unknown> {
  const { title, description } = checkText(draft);
  const started = hasStarted(current);
  const currentStart = current.snippet?.scheduledStartTime ?? '';
  const keepStart = started || Date.parse(draft.scheduledStartTime) === Date.parse(currentStart);
  const monitor = current.contentDetails?.monitorStream;
  const captions = current.contentDetails?.closedCaptionsType;
  return {
    id: current.id,
    snippet: { title, description, scheduledStartTime: keepStart ? currentStart : checkStart(draft.scheduledStartTime) },
    status: { privacyStatus: draft.privacy },
    contentDetails: {
      ...(started ? {} : { enableAutoStart: draft.autoStart, latencyPreference: draft.latency }),
      enableAutoStop: draft.autoStop,
      enableDvr: draft.rewind,
      enableEmbed: draft.embedding,
      ...(captions ? { closedCaptionsType: captions } : {}),
      monitorStream: {
        enableMonitorStream: monitor?.enableMonitorStream ?? false,
        ...(monitor?.enableMonitorStream ? { broadcastStreamDelayMs: monitor.broadcastStreamDelayMs ?? 0 } : {}),
      },
    },
  };
}

/** The video update that brings a stream's video in line with the draft, or null when it already is. */
export function updateVideoBody(current: YouTubeVideoDetailsResource, draft: YouTubeStreamDraft): Record<string, unknown> | null {
  const { title, description } = checkText(draft);
  const { snippet = {}, status = {} } = current;
  const paid = current.paidProductPlacementDetails?.hasPaidProductPlacement ?? false;
  const categoryId = draft.categoryId || snippet.categoryId;
  const language = draft.language || snippet.defaultAudioLanguage;
  const unchanged = (snippet.categoryId ?? '') === (categoryId ?? '')
    && (snippet.defaultAudioLanguage ?? '') === (language ?? '')
    && JSON.stringify(snippet.tags ?? []) === JSON.stringify(draft.tags)
    && (status.selfDeclaredMadeForKids ?? draft.madeForKids) === draft.madeForKids
    && (status.containsSyntheticMedia ?? false) === draft.alteredContent
    && (status.embeddable ?? draft.embedding) === draft.embedding
    && paid === draft.paidPromotion;
  if (unchanged) return null;
  return {
    id: current.id,
    snippet: { ...(snippet.defaultLanguage ? { defaultLanguage: snippet.defaultLanguage } : {}), ...(language ? { defaultAudioLanguage: language } : {}), title, description, categoryId, tags: draft.tags },
    status: {
      privacyStatus: draft.privacy,
      license: status.license ?? 'youtube',
      publicStatsViewable: status.publicStatsViewable ?? true,
      ...(status.publishAt ? { publishAt: status.publishAt } : {}),
      embeddable: draft.embedding,
      selfDeclaredMadeForKids: draft.madeForKids,
      containsSyntheticMedia: draft.alteredContent,
    },
    paidProductPlacementDetails: { hasPaidProductPlacement: draft.paidPromotion },
  };
}

export function readStreamDraft(broadcast: YouTubeBroadcastResource, video: YouTubeVideoDetailsResource | undefined, playlistId: string): YouTubeStreamDraft {
  const defaults = createDefaultYouTubeStreamDraft();
  const { snippet = {}, status = {}, contentDetails = {} } = broadcast;
  return {
    title: snippet.title ?? '',
    description: snippet.description ?? '',
    scheduledStartTime: snippet.scheduledStartTime ?? '',
    privacy: readPrivacy(status.privacyStatus),
    madeForKids: video?.status?.selfDeclaredMadeForKids ?? status.selfDeclaredMadeForKids ?? null,
    thumbnailId: '',
    categoryId: video?.snippet?.categoryId ?? '',
    playlistId,
    tags: video?.snippet?.tags ?? [],
    language: video?.snippet?.defaultAudioLanguage ?? '',
    paidPromotion: video?.paidProductPlacementDetails?.hasPaidProductPlacement ?? false,
    alteredContent: video?.status?.containsSyntheticMedia ?? false,
    latency: YOUTUBE_LATENCIES.find((latency) => latency === contentDetails.latencyPreference) ?? defaults.latency,
    rewind: contentDetails.enableDvr ?? defaults.rewind,
    embedding: contentDetails.enableEmbed ?? defaults.embedding,
    autoStart: contentDetails.enableAutoStart ?? defaults.autoStart,
    autoStop: contentDetails.enableAutoStop ?? defaults.autoStop,
  };
}
