import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StreamSource } from '../../../shared/desktop-api';
import { getOriginSourceId, getSourceRuntimeId } from '../../source/source-runtime';
import { runMediaPlaybackCommand, type MediaPlaybackCommand, type PreviewMediaPlaybackState } from '../../source/media-playback';

export interface UsePreviewAuditionParams {
  /** Draft sources available to the editor, including their origin IDs. */
  sources: readonly StreamSource[];
  /** Runtime IDs visible in the active Studio Preview scene. */
  previewSourceIds: ReadonlySet<string>;
  /** Logical IDs visible in the active Preview graph. */
  previewOriginSourceIds: ReadonlySet<string>;
  /** Collection identity prevents a same-ID source in another workspace inheriting an audition. */
  scopeKey?: string;
  onError: (message: string) => void;
}

export interface PreviewAuditionResult {
  /** Runtime IDs with a separate decoder because the operator explicitly auditioned them. */
  auditionSourceIds: ReadonlySet<string>;
  /** Isolated audio/video decoders keyed by runtime ID; never passed to Program audio routing. */
  elements: Map<string, HTMLMediaElement>;
  /** Ready Preview-only overlay elements; absent until the isolated frame can be drawn. */
  renderElements: ReadonlyMap<string, HTMLVideoElement>;
  /** Runtime-keyed transport state, projected to logical IDs by useEditorRuntimes. */
  playbackStates: Record<string, PreviewMediaPlaybackState>;
  registerElement: (sourceId: string, element: HTMLMediaElement | null) => void;
  updatePlaybackState: (sourceId: string, state: PreviewMediaPlaybackState) => void;
  start: (sourceId: string) => void;
  toggle: (sourceId: string) => void;
  restart: (sourceId: string) => void;
  stop: (sourceId: string) => void;
}

/**
 * Owns the one isolated Preview audition decoder. Until an operator starts an
 * audition, Preview continues to render the shared live feed for aliased media.
 */
export function usePreviewAudition({ sources, previewSourceIds, previewOriginSourceIds, scopeKey = '', onError }: UsePreviewAuditionParams): PreviewAuditionResult {
  const elements = useRef(new Map<string, HTMLMediaElement>());
  const [audition, setAudition] = useState<{ runtimeId: string; originId: string; scopeKey: string } | null>(null);
  const [playbackStates, setPlaybackStates] = useState<Record<string, PreviewMediaPlaybackState>>({});
  const [readySourceIds, setReadySourceIds] = useState<ReadonlySet<string>>(() => new Set());
  const pendingAutoplaySourceId = useRef<string | null>(null);
  const sourcesRef = useRef(sources);
  const previewSourceIdsRef = useRef(previewSourceIds);
  const previewOriginSourceIdsRef = useRef(previewOriginSourceIds);
  const scopeKeyRef = useRef(scopeKey);
  const onErrorRef = useRef(onError);
  const playbackStatesRef = useRef(playbackStates);
  sourcesRef.current = sources;
  previewSourceIdsRef.current = previewSourceIds;
  previewOriginSourceIdsRef.current = previewOriginSourceIds;
  scopeKeyRef.current = scopeKey;
  onErrorRef.current = onError;
  playbackStatesRef.current = playbackStates;

  const resolveRuntimeId = useCallback((sourceId: string) => {
    if (!previewOriginSourceIdsRef.current.has(sourceId)) return null;
    const source = sourcesRef.current.find((candidate) => getOriginSourceId(candidate) === sourceId
      && candidate.kind === 'media' && (candidate.mediaKind === 'video' || candidate.mediaKind === 'audio'));
    if (!source) return null;
    const runtimeId = getSourceRuntimeId(source);
    return previewSourceIdsRef.current.has(runtimeId) ? runtimeId : null;
  }, []);

  const selectAudition = useCallback((runtimeId: string, originId: string) => {
    const next = { runtimeId, originId, scopeKey: scopeKeyRef.current };
    setAudition((current) => current?.runtimeId === next.runtimeId && current.originId === next.originId
      && current.scopeKey === next.scopeKey ? current : next);
  }, []);

  const command = useCallback((sourceId: string, mediaCommand: MediaPlaybackCommand) => {
    const runtimeId = resolveRuntimeId(sourceId);
    if (!runtimeId) return;
    const element = elements.current.get(runtimeId);
    if (!element) {
      if (mediaCommand === 'stop') {
        if (pendingAutoplaySourceId.current === runtimeId) pendingAutoplaySourceId.current = null;
        return;
      }
      pendingAutoplaySourceId.current = runtimeId;
      selectAudition(runtimeId, sourceId);
      return;
    }
    if (mediaCommand !== 'stop' && playbackStatesRef.current[runtimeId]?.ready !== true) {
      pendingAutoplaySourceId.current = runtimeId;
      selectAudition(runtimeId, sourceId);
      return;
    }
    selectAudition(runtimeId, sourceId);
    if (pendingAutoplaySourceId.current === runtimeId) pendingAutoplaySourceId.current = null;
    void runMediaPlaybackCommand(element, mediaCommand, onErrorRef.current);
  }, [resolveRuntimeId, selectAudition]);

  const registerElement = useCallback((sourceId: string, element: HTMLMediaElement | null) => {
    if (element) {
      elements.current.set(sourceId, element);
      setReadySourceIds((current) => {
        if (!current.has(sourceId)) return current;
        const next = new Set(current);
        next.delete(sourceId);
        return next;
      });
      setPlaybackStates((current) => current[sourceId]?.paused === true && current[sourceId]?.ended === false
        && current[sourceId]?.ready === false ? current : {
          ...current,
          [sourceId]: { paused: true, ended: false, ready: false },
      });
      return;
    }
    elements.current.delete(sourceId);
    if (pendingAutoplaySourceId.current === sourceId) pendingAutoplaySourceId.current = null;
    setReadySourceIds((current) => {
      if (!current.has(sourceId)) return current;
      const next = new Set(current);
      next.delete(sourceId);
      return next;
    });
    setPlaybackStates((current) => {
      if (!(sourceId in current)) return current;
      const next = { ...current };
      delete next[sourceId];
      return next;
    });
  }, []);

  const updatePlaybackState = useCallback((sourceId: string, state: PreviewMediaPlaybackState) => {
    setPlaybackStates((current) => {
      const previous = current[sourceId];
      return previous?.paused === state.paused && previous.ended === state.ended && previous.ready === state.ready
        && previous.currentTime === state.currentTime && previous.duration === state.duration
        ? current : { ...current, [sourceId]: state };
    });
    setReadySourceIds((current) => {
      if (current.has(sourceId) === state.ready) return current;
      const next = new Set(current);
      if (state.ready) next.add(sourceId);
      else next.delete(sourceId);
      return next;
    });
    if (pendingAutoplaySourceId.current !== sourceId || !state.ready) return;
    pendingAutoplaySourceId.current = null;
    const element = elements.current.get(sourceId);
    if (!element) return;
    if (!state.paused) return;
    void runMediaPlaybackCommand(element, 'toggle', onErrorRef.current);
  }, []);

  const start = useCallback((sourceId: string) => command(sourceId, 'toggle'), [command]);
  const toggle = useCallback((sourceId: string) => command(sourceId, 'toggle'), [command]);
  const restart = useCallback((sourceId: string) => command(sourceId, 'restart'), [command]);
  const stop = useCallback((sourceId: string) => command(sourceId, 'stop'), [command]);

  const auditionSourceIds = useMemo(() => audition
    && audition.scopeKey === scopeKey
    && previewOriginSourceIds.has(audition.originId)
    && previewSourceIds.has(audition.runtimeId)
    ? new Set([audition.runtimeId]) : new Set<string>(),
  [audition, previewOriginSourceIds, scopeKey, previewSourceIds]);
  const renderElements = useMemo(() => new Map([...elements.current].filter(([sourceId, element]) =>
    element.tagName === 'VIDEO' && readySourceIds.has(sourceId) && auditionSourceIds.has(sourceId))
    .map(([sourceId, element]) => [sourceId, element as HTMLVideoElement])),
  [auditionSourceIds, readySourceIds]);

  // Leaving the original Preview occurrence cancels its pending start and
  // evicts the audition decoder. A different alias of the same asset cannot
  // inherit the selection merely because it shares a runtime resource ID.
  useEffect(() => {
    if (!audition || auditionSourceIds.has(audition.runtimeId)) return;
    if (pendingAutoplaySourceId.current === audition.runtimeId) pendingAutoplaySourceId.current = null;
    setAudition(null);
    setPlaybackStates((current) => {
      if (!(audition.runtimeId in current)) return current;
      const next = { ...current };
      delete next[audition.runtimeId];
      return next;
    });
  }, [audition, auditionSourceIds]);

  return {
    auditionSourceIds,
    elements: elements.current,
    renderElements,
    playbackStates,
    registerElement,
    updatePlaybackState,
    start,
    toggle,
    restart,
    stop,
  };
}
