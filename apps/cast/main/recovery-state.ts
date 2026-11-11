/**
 * Main-held operator state that survives a renderer crash.
 *
 * The renderer reports its live output (item, playlist row, slide) here as it
 * changes. After an automatic reload, `markRecovered` arms a one-shot flag and
 * the fresh renderer pulls `takeRecoveryInfo` once at boot to restore the live
 * slide and show the "recovered" banner. NDI output routing is already held by
 * the main-process NDI service and re-hydrated by the renderer, so it is not
 * duplicated here.
 *
 * The decoder is strict: the renderer is untrusted input.
 */
import { CodecError, type CodecContext } from '@lumacast/protocol';

export interface LiveRecoveryState {
  itemRef: { type: 'presentation' | 'lyric'; id: string };
  playlistEntryId: string | null;
  slideId: string;
}

export interface RecoveryInfo {
  recovered: boolean;
  liveState: LiveRecoveryState | null;
}

const MAX_ID_LENGTH = 256;
const recoveryContext = (path = ''): CodecContext => ({ boundary: 'rpc', operation: 'reportLiveState', path });

function decodeId(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new CodecError(recoveryContext(path), `must be a non-empty string of at most ${MAX_ID_LENGTH} characters`);
  }
  return value;
}

/** `null` means "nothing is live". Anything else must match the exact shape. */
export function decodeLiveRecoveryState(value: unknown): LiveRecoveryState | null {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new CodecError(recoveryContext(), 'must be an object or null');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'itemRef' && key !== 'playlistEntryId' && key !== 'slideId') {
      throw new CodecError(recoveryContext(key), 'unknown field');
    }
  }
  const item = record.itemRef;
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    throw new CodecError(recoveryContext('itemRef'), 'must be an object');
  }
  const itemRecord = item as Record<string, unknown>;
  for (const key of Object.keys(itemRecord)) {
    if (key !== 'type' && key !== 'id') throw new CodecError(recoveryContext(`itemRef.${key}`), 'unknown field');
  }
  if (itemRecord.type !== 'presentation' && itemRecord.type !== 'lyric') {
    throw new CodecError(recoveryContext('itemRef.type'), "must be 'presentation' or 'lyric'");
  }
  return {
    itemRef: { type: itemRecord.type, id: decodeId(itemRecord.id, 'itemRef.id') },
    playlistEntryId: record.playlistEntryId === null ? null : decodeId(record.playlistEntryId, 'playlistEntryId'),
    slideId: decodeId(record.slideId, 'slideId'),
  };
}

export interface RecoveryStateStore {
  /** Validates and stores the renderer's latest live state (`null` = nothing live). */
  reportLiveState(value: unknown): void;
  /** Arms the one-shot recovered flag; called when main reloads a crashed renderer. */
  markRecovered(): void;
  /** Returns the pending recovery info once, then clears the recovered flag. */
  takeRecoveryInfo(): RecoveryInfo;
}

export function createRecoveryStateStore(): RecoveryStateStore {
  let liveState: LiveRecoveryState | null = null;
  let recovered = false;
  return {
    reportLiveState(value) {
      liveState = decodeLiveRecoveryState(value);
    },
    markRecovered() {
      recovered = true;
    },
    takeRecoveryInfo() {
      const info: RecoveryInfo = { recovered, liveState: recovered ? liveState : null };
      recovered = false;
      return info;
    },
  };
}
