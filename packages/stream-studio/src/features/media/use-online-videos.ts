import { useCallback, useEffect } from 'react';
import type { OnlineVideoCommand, StreamAPI } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { onlineVideoState, setOnlineVideoPlayback } from '../../source/online-video-playback';
import type { RuntimeSource } from '../../source/source-runtime';

/** Playback of online videos. Program and Preview share one page, and so one position, for each video. */
export function useOnlineVideos({ api, sources, programSourceIds, previewSourceIds, onError }: {
  api: StreamAPI;
  sources: readonly RuntimeSource[];
  programSourceIds: ReadonlySet<string>;
  previewSourceIds: ReadonlySet<string>;
  onError: (message: string) => void;
}) {
  const control = useCallback((runtimeId: string, command: OnlineVideoCommand | { type: 'toggle' }) => {
    const state = onlineVideoState(runtimeId);
    if (!state) return;
    // The page answers a moment later; until then the position must not jump back to where it was.
    if (command.type === 'seek') setOnlineVideoPlayback(runtimeId, { ...state, currentTime: command.time, ended: false });
    const sent = command.type === 'toggle' ? { type: state.paused ? 'play' as const : 'pause' as const } : command;
    api.controlOnlineVideo(runtimeId, sent).catch((error: unknown) => onError(friendlyError(error)));
  }, [api, onError]);

  // A video started in Preview would otherwise play on in its scene's thumbnail.
  useEffect(() => {
    for (const { id, kind } of sources) {
      if (kind === 'online-video' && !programSourceIds.has(id) && !previewSourceIds.has(id)
        && onlineVideoState(id)?.paused === false) control(id, { type: 'pause' });
    }
  }, [sources, programSourceIds, previewSourceIds, control]);

  return control;
}
