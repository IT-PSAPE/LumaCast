import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildVideoBackgroundClaimKey, buildVideoNodeClaimKey, SceneVideoResourcesContext, useKVideo } from '@lumacast/canvas';
import type { RenderScene, ResolvedMediaState } from '@lumacast/composition';
import { decideMediaActivation } from '@lumacast/playback';
import { collectSceneVideoSessions, type SceneVideoSession } from './scene-video-sessions';

const INITIAL_VIDEO = { autoplay: false, loop: false, muted: true, playbackRate: 1, externalPlayback: true } as const;
const LOADING_MEDIA = { status: 'loading' } as const;

type PublishMedia = (key: string, value: ResolvedMediaState | null) => void;

export interface SceneVideoAudioLease {
  setMonitorEnabled(enabled: boolean): void;
  isCaptureConnected(): boolean;
  release(): void;
}

export type RetainSceneVideoAudio = (
  element: HTMLVideoElement,
  onCaptureConnected: () => void,
) => SceneVideoAudioLease;

function VideoSessionOwner({ session, claimKey, audible, publish, retainAudioElement }: {
  session: SceneVideoSession;
  claimKey: string;
  audible: boolean;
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
  const audioLease = useRef<SceneVideoAudioLease | null>(null);
  const monitorEnabled = useRef(audible);
  const [captureConnectedVideo, setCaptureConnectedVideo] = useState<HTMLVideoElement | null>(null);
  const audioCaptureConnected = video !== null && captureConnectedVideo === video;

  useLayoutEffect(() => () => {
    activeVideo.current?.pause();
    activeVideo.current = null;
    publish(key, null);
  }, [key, publish]);
  useLayoutEffect(() => publish(key, media), [key, media, publish]);

  useEffect(() => {
    if (!video || !retainAudioElement) return undefined;
    const lease = retainAudioElement(video, () => setCaptureConnectedVideo(video));
    audioLease.current = lease;
    lease.setMonitorEnabled(monitorEnabled.current);
    if (lease.isCaptureConnected()) setCaptureConnectedVideo(video);
    return () => {
      if (audioLease.current === lease) audioLease.current = null;
      lease.release();
    };
  }, [retainAudioElement, video]);

  useLayoutEffect(() => {
    monitorEnabled.current = audible;
    if (!video) {
      activeVideo.current = null;
      return;
    }
    audioLease.current?.setMonitorEnabled(audible);
    // Program visibility controls only the speaker monitor while its source is
    // connected to the capture bus. Before that async connection succeeds (or
    // if Web Audio is unavailable), retain native local muting behavior.
    video.muted = muted || (!audible && !audioCaptureConnected);
    video.loop = loop;
    video.playbackRate = playbackRate;
    const action = decideMediaActivation({
      wasActive: activeVideo.current === video,
      active: true,
      restartOnEntry: false,
      playOnEntry: autoplay,
      ended: video.ended,
    });
    activeVideo.current = video;
    if (action === 'play') void video.play().catch(() => undefined);
  }, [audioCaptureConnected, audible, autoplay, loop, muted, playbackRate, video]);

  return null;
}

/** Keep decoder ownership above its paint surface and key it independently of slide and element IDs. */
export function SceneVideoPlayback({ scene, surface, audible, children, retainAudioElement }: {
  scene: RenderScene;
  surface: 'show' | 'ndi-show';
  audible: boolean;
  children: ReactNode;
  retainAudioElement?: RetainSceneVideoAudio;
}) {
  const sessions = useMemo(() => collectSceneVideoSessions(scene), [scene]);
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
      claimKey={session.node
        ? buildVideoNodeClaimKey(surface, session.node.element.id)
        : buildVideoBackgroundClaimKey(surface, scene.slide.id)}
      audible={audible}
      publish={publish}
      retainAudioElement={retainAudioElement}
    />)}
    {children}
  </SceneVideoResourcesContext.Provider>;
}
