import { useEffect, useMemo, useRef } from 'react';
import { getLayerVideoElement } from '@lumacast/canvas';
import { LAYER_VIDEO_NODE_ID, type BindingValue, type RenderScene } from '@lumacast/composition';
import { sceneVideoSource, type NdiGpuSceneSnapshot, type NdiOutputName } from '@lumacast/protocol';
import { collectSceneVideoSessions } from '../../rendering/scene-video-sessions';
import { getProgramSceneVideoClocks, subscribeToProgramSceneVideoClockChanges } from '../../rendering/scene-video-playback';
import { claimNdiTakeCorrelation, consumeNdiTakeCorrelation, doesTakeCorrelationMatch, hasPendingNdiTakeCorrelation, type NdiTakeCorrelationClaim } from '../../utils/ndi-take-correlation';
import { castApi } from '@renderer/runtime/cast-gateway';

const NO_IMAGES: readonly string[] = [];

export function useNdiGpuScenePublisher(name: NdiOutputName, surface: NdiGpuSceneSnapshot['surface'], enabled: boolean, scene: RenderScene, binding: BindingValue, outputScopeKey: string | null, standbyImages: readonly string[] = NO_IMAGES) {
  const revision = useMemo(() => {
    // The inputs are read here only to declare them as triggers: any change mints a new revision.
    void [scene, binding, outputScopeKey, enabled];
    return { id: crypto.randomUUID(), changedAtMs: Date.now() };
  }, [scene, binding, outputScopeKey, enabled]);
  const revisionId = revision.id;
  const pending = useRef(new Map<string, NdiTakeCorrelationClaim>());
  const current = useRef({ enabled, slideId: scene.slide.id, outputScopeKey });
  current.current = { enabled, slideId: scene.slide.id, outputScopeKey };
  useEffect(() => castApi.onNdiFrameReleased((release) => {
    if (release.name !== name || !release.accepted || !release.attemptId) return;
    const separator = release.attemptId.lastIndexOf(':');
    if (separator < 0) return;
    const revisionId = release.attemptId.slice(0, separator);
    const claim = pending.current.get(revisionId);
    if (claim && current.current.enabled && doesTakeCorrelationMatch(claim, current.current.slideId, current.current.outputScopeKey)) {
      consumeNdiTakeCorrelation(name, claim.sequenceId);
      pending.current.delete(revisionId);
    }
  }), [name]);
  useEffect(() => {
    if (!enabled) { pending.current.clear(); return; }
    const src = sceneVideoSource(scene.nodes, LAYER_VIDEO_NODE_ID);
    const publish = () => {
      const observedAtMs = Date.now();
      const video = src ? getLayerVideoElement(src) : null;
      const claim = claimNdiTakeCorrelation(name, scene.slide.id, outputScopeKey);
      if (claim && !pending.current.has(revisionId)) {
        pending.current.set(revisionId, claim);
        while (pending.current.size > 64) pending.current.delete(pending.current.keys().next().value!);
      }
      castApi.publishNdiGpuScene({ name, surface, revisionId, scene, binding,
        // Publish the source before its first decoded frame so the output
        // window can retain and load its own muted copy immediately.
        layerVideo: src ? { src, currentTime: video?.currentTime ?? 0, playing: Boolean(video && !video.paused && !video.ended),
          loop: video?.loop ?? false, playbackRate: video?.playbackRate ?? 1, observedAtMs } : null,
        ...(surface === 'program' ? { authoredVideoClocks: getProgramSceneVideoClocks(collectSceneVideoSessions(scene), observedAtMs) } : {}),
        ...(standbyImages.length > 0 ? { standbyImages: [...standbyImages] } : {}),
        telemetry: { captureDurationMs: 0, readbackDurationMs: 0, skippedCaptures: 0, framesDroppedBackpressure: 0, correctiveFrameRetries: 0,
          signatureChangedAtMs: revision.changedAtMs, rendererSendAtMs: observedAtMs,
          ...(claim ? { takeSessionId: claim.sessionId, takeSequenceId: claim.sequenceId, takeKind: claim.kind, takeReason: claim.reason, takeIssuedAtMs: claim.takeIssuedAtMs } : {}),
        },
      });
    };
    const unsubscribeClockChanges = surface === 'program'
      ? subscribeToProgramSceneVideoClockChanges(publish)
      : () => undefined;
    publish();
    const timer = setInterval(() => { if (src || hasPendingNdiTakeCorrelation(name, scene.slide.id, outputScopeKey)) publish(); }, 100);
    return () => { unsubscribeClockChanges(); clearInterval(timer); };
  }, [enabled, name, surface, scene, binding, outputScopeKey, revision, revisionId, standbyImages]);
}
