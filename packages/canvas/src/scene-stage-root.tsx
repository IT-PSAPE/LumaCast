import { useContext, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import Konva from 'konva';
import type { SceneSurface } from '@lumacast/composition';
import { KonvaRenderer } from 'react-konva';
import { BindingProvider, useBinding } from './binding-context';
import { SceneVideoResourcesContext, SceneVideoSilenceContext } from './scene-video-resources';

const CONCURRENT_ROOT = 1;

type StageContainer = ReturnType<typeof KonvaRenderer.createContainer>;

interface SceneStageRootProps {
  ref?: Ref<Konva.Stage>;
  /** The surface every node below is drawn for. */
  surface: SceneSurface;
  width: number;
  height: number;
  className?: string;
  listening?: boolean;
  children: ReactNode;
}

function assignRef(ref: Ref<Konva.Stage> | undefined, stage: Konva.Stage | null): void {
  if (typeof ref === 'function') ref(stage);
  else if (ref) ref.current = stage;
}

/**
 * The stage of a picture that is only looked at. react-konva's own `Stage`
 * hands its children every context above it, so each one renders again whenever
 * any of them changes: with a thumbnail per slide and song, that was most of
 * the canvases in the window for every slide taken. This one subscribes to the
 * contexts that scene nodes read and to no other. A scene node that starts to
 * read another context needs it added here.
 */
export function SceneStageRoot({ ref, surface, width, height, className, listening = true, children }: SceneStageRootProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const stage = useRef<Konva.Stage | null>(null);
  const container = useRef<StageContainer | null>(null);
  const binding = useBinding();
  const resources = useContext(SceneVideoResourcesContext);
  // Another surface's videos say nothing to this one, and they change with every slide taken.
  const videoResources = resources?.surface === surface ? resources : null;
  const silenced = useContext(SceneVideoSilenceContext);
  const latestRef = useRef(ref);

  useLayoutEffect(() => {
    const created = new Konva.Stage({ container: host.current!, width: 0, height: 0 });
    stage.current = created;
    container.current = KonvaRenderer.createContainer(
      created, CONCURRENT_ROOT, null, false, null, '', console.error, console.error, console.error, () => undefined,
    );
    return () => {
      assignRef(latestRef.current, null);
      // Before the stage goes, or work still pending in the tree runs on a destroyed one.
      KonvaRenderer.flushSyncFromReconciler(() => {
        KonvaRenderer.updateContainer(null, container.current, null);
      });
      container.current = null;
      created.destroy();
      stage.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const current = stage.current!;
    latestRef.current = ref;
    current.setAttrs({ width, height, listening });
    assignRef(ref, current);
    // Synchronous, so an effect of the parent finds the layers and nodes of this render.
    KonvaRenderer.flushSyncFromReconciler(() => {
      KonvaRenderer.updateContainer(
        <BindingProvider value={binding}>
          <SceneVideoResourcesContext.Provider value={videoResources}>
            <SceneVideoSilenceContext.Provider value={silenced}>{children}</SceneVideoSilenceContext.Provider>
          </SceneVideoResourcesContext.Provider>
        </BindingProvider>,
        container.current, null,
      );
    });
  });

  return <div ref={host} className={className} />;
}
