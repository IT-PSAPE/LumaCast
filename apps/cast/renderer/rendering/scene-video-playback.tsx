import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildVideoBackgroundClaimKey, buildVideoNodeClaimKey, getLayerVideoElement, SceneVideoResourcesContext, useKVideo } from '@lumacast/canvas';
import type { RenderScene, ResolvedMediaState } from '@lumacast/composition';
import type { NdiGpuAuthoredVideoClock } from '@lumacast/protocol';
import { decideMediaActivation, projectMediaClockTime, shouldSeekMediaClock } from '@lumacast/playback';
import { collectSceneVideoSessions, type SceneVideoSession } from './scene-video-sessions';

const INITIAL_VIDEO = { autoplay: false, loop: false, muted: true, playbackRate: 1, externalPlayback: true } as const;
const LOADING_MEDIA = { status: 'loading' } as const;

type PublishMedia = (key: string, value: ResolvedMediaState | null) => void;
type ProgramClockReason = NonNullable<NdiGpuAuthoredVideoClock['reason']>;
const PROGRAM_CLOCK_REASONS: readonly ProgramClockReason[] = ['play', 'pause', 'ended', 'seeked', 'ratechange'];
const PROGRAM_CLOCK_EVENTS = [...PROGRAM_CLOCK_REASONS, 'loadedmetadata'] as const;

interface ProgramVideoClockOwner {
  src: string;
  video: HTMLVideoElement;
  reason?: ProgramClockReason;
}

const programVideoClockOwners = new Map<string, ProgramVideoClockOwner>();
const programVideoClockListeners = new Set<() => void>();

/** Read the loaded, visible Program decoders at the instant a scene is published. */
export function getProgramSceneVideoClocks(
  sessions: readonly SceneVideoSession[],
  observedAtMs: number,
): NdiGpuAuthoredVideoClock[] {
  return sessions.flatMap((session) => {
    const owner = programVideoClockOwners.get(session.key);
    if (!owner || owner.src !== session.src || owner.video.readyState < HTMLMediaElement.HAVE_METADATA) return [];
    const currentTime = owner.video.currentTime;
    if (!Number.isFinite(currentTime) || currentTime < 0) return [];
    const { video } = owner;
    const clock: NdiGpuAuthoredVideoClock = {
      key: session.key,
      src: session.src,
      currentTime,
      playing: !video.paused && !video.ended,
      ended: video.ended,
      loop: video.loop,
      playbackRate: video.playbackRate,
      observedAtMs,
      ...(owner.reason ? { reason: owner.reason } : {}),
    };
    owner.reason = undefined;
    return [clock];
  });
}

/** The player that a file on Program has now, in the slide or on the video layer. */
export function programVideo(src: string): HTMLVideoElement | null {
  for (const owner of programVideoClockOwners.values()) if (owner.src === src) return owner.video;
  return getLayerVideoElement(src);
}

/** The videos of the scene on Program, by their mounted session. */
const programSessions = new Set<object>();

/** Whether the scene on Program has a video, also one that is paused or still loading. */
export function hasProgramSceneVideo(): boolean {
  return programSessions.size > 0;
}

/** Sparse transport-state changes refresh the current scene snapshot; no timeupdate polling. */
export function subscribeToProgramSceneVideoClockChanges(listener: () => void): () => void {
  programVideoClockListeners.add(listener);
  return () => { programVideoClockListeners.delete(listener); };
}

function registerProgramVideoClockOwner(key: string, src: string, video: HTMLVideoElement): () => void {
  const owner: ProgramVideoClockOwner = { src, video };
  programVideoClockOwners.set(key, owner);
  const onPlaybackChange = (event: Event) => {
    if (programVideoClockOwners.get(key) !== owner) return;
    if (PROGRAM_CLOCK_REASONS.includes(event.type as ProgramClockReason)) owner.reason = event.type as ProgramClockReason;
    programVideoClockListeners.forEach((listener) => listener());
  };
  for (const event of PROGRAM_CLOCK_EVENTS) {
    video.addEventListener(event, onPlaybackChange);
  }
  // A clock may not have existed when the scene first reached the output.
  // Notify once when the Program decoder becomes available so a still-loading
  // Audience decoder can seed before it starts.
  programVideoClockListeners.forEach((listener) => listener());
  return () => {
    for (const event of PROGRAM_CLOCK_EVENTS) {
      video.removeEventListener(event, onPlaybackChange);
    }
    if (programVideoClockOwners.get(key) === owner) {
      programVideoClockOwners.delete(key);
      programVideoClockListeners.forEach((listener) => listener());
    }
  };
}

export interface SceneVideoAudioLease {
  setMonitorEnabled(enabled: boolean): void;
  isCaptureConnected(): boolean;
  release(): void;
}

export type RetainSceneVideoAudio = (
  element: HTMLVideoElement,
  onCaptureConnected: () => void,
  onCaptureDisconnected: () => void,
) => SceneVideoAudioLease;

function VideoSessionOwner({ session, surface, claimKey, audible, silent, clock, publish, retainAudioElement }: {
  session: SceneVideoSession;
  surface: 'show' | 'ndi-show';
  claimKey: string;
  audible: boolean;
  silent: boolean;
  clock?: NdiGpuAuthoredVideoClock;
  publish: PublishMedia;
  retainAudioElement?: RetainSceneVideoAudio;
}) {
  // The initial warm claim may belong to a previous slide after a take. It
  // is only used to acquire this session's decoder on entry.
  const [entryClaimKey] = useState(claimKey);
  const media = useKVideo(session.src, INITIAL_VIDEO, false, entryClaimKey);
  const video = media.status === 'loaded' ? media.resource as HTMLVideoElement : null;
  const { key, autoplay, loop, muted, playbackRate } = session;
  const activeVideo = useRef<HTMLVideoElement | null>(null);
  const clockAppliedVideo = useRef<HTMLVideoElement | null>(null);
  const playRequestedVideo = useRef<HTMLVideoElement | null>(null);
  const audioLease = useRef<SceneVideoAudioLease | null>(null);
  const monitorEnabled = useRef(audible);
  const [captureConnectedVideo, setCaptureConnectedVideo] = useState<HTMLVideoElement | null>(null);
  const [metadataRevision, setMetadataRevision] = useState(0);
  const audioCaptureConnected = video !== null && captureConnectedVideo === video;

  useLayoutEffect(() => () => {
    activeVideo.current?.pause();
    activeVideo.current = null;
    publish(key, null);
  }, [key, publish]);
  useLayoutEffect(() => publish(key, media), [key, media, publish]);

  const onProgram = surface === 'show' && media.status !== 'broken';
  useLayoutEffect(() => {
    if (!onProgram) return undefined;
    const own = {};
    programSessions.add(own);
    return () => { programSessions.delete(own); };
  }, [onProgram]);

  useLayoutEffect(() => {
    if (surface !== 'show' || !video) return undefined;
    return registerProgramVideoClockOwner(key, session.src, video);
  }, [key, session.src, surface, video]);

  useEffect(() => {
    if (!video || !retainAudioElement) return undefined;
    let active = true;
    const disconnect = () => {
      if (active) setCaptureConnectedVideo((current) => current === video ? null : current);
    };
    const lease = retainAudioElement(
      video,
      () => { if (active) setCaptureConnectedVideo(video); },
      disconnect,
    );
    audioLease.current = lease;
    lease.setMonitorEnabled(monitorEnabled.current);
    if (lease.isCaptureConnected()) setCaptureConnectedVideo(video);
    return () => {
      active = false;
      setCaptureConnectedVideo((current) => current === video ? null : current);
      if (audioLease.current === lease) audioLease.current = null;
      lease.release();
    };
  }, [retainAudioElement, video]);

  useEffect(() => {
    if (!video) return undefined;
    const onLoadedMetadata = () => setMetadataRevision((revision) => revision + 1);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) onLoadedMetadata();
    return () => video.removeEventListener('loadedmetadata', onLoadedMetadata);
  }, [video]);

  useLayoutEffect(() => {
    monitorEnabled.current = audible;
    if (!video) {
      activeVideo.current = null;
      clockAppliedVideo.current = null;
      playRequestedVideo.current = null;
      return;
    }
    audioLease.current?.setMonitorEnabled(audible);
    // Program visibility controls only the speaker monitor while its source is
    // connected to the capture bus. Before that async connection succeeds (or
    // if Web Audio is unavailable), retain native local muting behavior.
    // `silent` mutes the element itself, so the capture bus hears nothing either.
    video.muted = muted || silent || (!audible && !audioCaptureConnected);
    const matchingClock = clock?.key === key && clock.src === session.src ? clock : null;
    video.loop = matchingClock?.loop ?? loop;
    video.playbackRate = matchingClock?.playbackRate ?? playbackRate;

    if (matchingClock && clockAppliedVideo.current !== video) {
      // Apply the first matching sample once. This covers both a fresh decoder
      // and a naturally-started decoder whose Program owner became available
      // later, without turning ordinary scene snapshots into seek commands.
      if (video.readyState < HTMLMediaElement.HAVE_METADATA) return;
      const target = projectMediaClockTime(matchingClock, Date.now(), video.duration);
      if (target !== null && shouldSeekMediaClock(video.currentTime, target, matchingClock.playing,
        matchingClock.loop ? video.duration : undefined)) {
        video.currentTime = target;
      }
      clockAppliedVideo.current = video;
      activeVideo.current = video;
      if (matchingClock.playing && !matchingClock.ended) {
        if (video.paused) {
          playRequestedVideo.current = video;
          void video.play().catch(() => undefined);
        } else {
          playRequestedVideo.current = video;
        }
      } else {
        video.pause();
      }
      return;
    }

    // State events are rare and are republished without a timer. They keep an
    // active Audience copy paused/playing, or follow an explicit Program seek,
    // without using ordinary same-source scene revisions as seek commands.
    if (matchingClock?.reason === 'play') {
      if (video.paused) {
        playRequestedVideo.current = video;
        void video.play().catch(() => undefined);
      }
      activeVideo.current = video;
      return;
    }
    if (matchingClock?.reason === 'pause' || matchingClock?.reason === 'ended') {
      const target = projectMediaClockTime(matchingClock, Date.now(), video.duration);
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA && target !== null
          && shouldSeekMediaClock(video.currentTime, target, false)) {
        video.currentTime = target;
      }
      if (!video.paused) video.pause();
      activeVideo.current = video;
      return;
    }
    if (matchingClock?.reason === 'seeked') {
      const target = projectMediaClockTime(matchingClock, Date.now(), video.duration);
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA && target !== null
          && shouldSeekMediaClock(video.currentTime, target, matchingClock.playing,
            matchingClock.loop ? video.duration : undefined)) {
        video.currentTime = target;
      }
      if (matchingClock.playing && !matchingClock.ended && video.paused) {
        playRequestedVideo.current = video;
        void video.play().catch(() => undefined);
      } else if ((!matchingClock.playing || matchingClock.ended) && !video.paused) {
        video.pause();
      }
      activeVideo.current = video;
      return;
    }
    const action = decideMediaActivation({
      wasActive: activeVideo.current === video,
      active: true,
      restartOnEntry: false,
      playOnEntry: autoplay,
      ended: video.ended,
    });
    activeVideo.current = video;
    if (action === 'play') {
      playRequestedVideo.current = video;
      void video.play().catch(() => undefined);
    }
  }, [audioCaptureConnected, audible, autoplay, clock, key, loop, metadataRevision, muted, playbackRate, session.src, silent, video]);

  return null;
}

/** Keep decoder ownership above its paint surface and key it independently of slide and element IDs. */
export function SceneVideoPlayback({ scene, surface, audible, silent = false, authoredVideoClocks, children, retainAudioElement }: {
  scene: RenderScene;
  surface: 'show' | 'ndi-show';
  /** Whether the local speakers play it. The capture bus hears it either way. */
  audible: boolean;
  /** Nobody hears it: neither the speakers nor the capture bus. */
  silent?: boolean;
  authoredVideoClocks?: readonly NdiGpuAuthoredVideoClock[];
  children: ReactNode;
  retainAudioElement?: RetainSceneVideoAudio;
}) {
  const sessions = useMemo(() => collectSceneVideoSessions(scene), [scene]);
  const clocksByKey = useMemo(() => new Map(authoredVideoClocks?.map((clock) => [clock.key, clock])), [authoredVideoClocks]);
  const [media, setMedia] = useState<ReadonlyMap<string, ResolvedMediaState>>(() => new Map());
  const publish = useCallback<PublishMedia>((key, value) => {
    setMedia((current) => {
      const previous = current.get(key);
      if (value === null ? !previous : previous === value) return current;
      const next = new Map(current);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    });
  }, []);
  const byNode = useMemo(() => new Map(sessions.map((session) => [session.node?.id ?? null, session])), [sessions]);
  const resources = useMemo(() => ({
    surface,
    getVideo(location: string | null, src: string) {
      const session = byNode.get(location);
      if (session?.src === src) return media.get(session.key) ?? LOADING_MEDIA;
      return undefined;
    },
  }), [byNode, media, surface]);

  return <SceneVideoResourcesContext.Provider value={resources}>
    {sessions.map((session) => <VideoSessionOwner
      key={session.key}
      session={session}
      surface={surface}
      claimKey={session.node
        ? buildVideoNodeClaimKey(surface, session.node.element.id)
        : buildVideoBackgroundClaimKey(surface, scene.slide.id)}
      audible={audible}
      silent={silent}
      clock={clocksByKey.get(session.key)}
      publish={publish}
      retainAudioElement={retainAudioElement}
    />)}
    {children}
  </SceneVideoResourcesContext.Provider>;
}
