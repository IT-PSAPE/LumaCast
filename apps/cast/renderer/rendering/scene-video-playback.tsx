import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildVideoBackgroundClaimKey, buildVideoNodeClaimKey, SceneVideoResourcesContext, useKVideo } from '@lumacast/canvas';
import type { RenderScene, ResolvedMediaState } from '@lumacast/composition';
import { decideMediaActivation } from '@lumacast/playback';
import { collectSceneVideoSessions, type SceneVideoSession } from './scene-video-sessions';

const INITIAL_VIDEO = { autoplay: false, loop: false, muted: true, playbackRate: 1, externalPlayback: true } as const;
const LOADING_MEDIA = { status: 'loading' } as const;

type PublishMedia = (key: string, value: ResolvedMediaState | null) => void;

function VideoSessionOwner({ session, claimKey, audible, publish }: {
  session: SceneVideoSession;
  claimKey: string;
  audible: boolean;
  publish: PublishMedia;
}) {
  // The initial warm claim may belong to a previous slide after a take. It
  // is only used to acquire this session's decoder on entry.
  const [entryClaimKey] = useState(claimKey);
  const media = useKVideo(session.src, INITIAL_VIDEO, false, entryClaimKey);
  const video = media.status === 'loaded' ? media.resource as HTMLVideoElement : null;
  const { key, autoplay, loop, muted, playbackRate } = session;
  const activeVideo = useRef<HTMLVideoElement | null>(null);

  useLayoutEffect(() => () => {
    activeVideo.current?.pause();
    activeVideo.current = null;
    publish(key, null);
  }, [key, publish]);
  useLayoutEffect(() => publish(key, media), [key, media, publish]);

  useLayoutEffect(() => {
    if (!video) {
      activeVideo.current = null;
      return;
    }
    video.muted = muted || !audible;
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
  }, [audible, autoplay, loop, muted, playbackRate, video]);

  return null;
}

/** Keep decoder ownership above its paint surface and key it independently of slide and element IDs. */
export function SceneVideoPlayback({ scene, surface, audible, children }: {
  scene: RenderScene;
  surface: 'show' | 'ndi-show';
  audible: boolean;
  children: ReactNode;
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
    />)}
    {children}
  </SceneVideoResourcesContext.Provider>;
}
