import type { Id } from '@lumacast/kernel';
import {
  CUE_TARGET_PROMPTS,
  findNamed,
  findSource,
  isSourceTarget,
  STREAM_OUTPUT_LABELS,
  STREAM_OUTPUTS,
  type CueClearLayer,
  type CueKind,
  type CuePayload,
  type LifecycleAction,
  type LifecycleTarget,
  type SavedStreamOutput,
  type StreamOutput,
  type StreamSceneChoice,
  type StreamSceneTarget,
  type StreamSourceTarget,
} from '@lumacast/automation';
import { InspectorField, Select } from '@lumacast/ui';
import { ChoiceField, type Choice } from './choice-field';
import { SlideFields } from './slide-fields';
import type { SlideItem } from './use-slide-items';

interface CueTargetOptions {
  overlayOptions: Choice[];
  stageOptions: Choice[];
  mediaLayerOptions: Choice[];
  videoOptions: Choice[];
  audioOptions: Choice[];
  automationOptions: Choice[];
  timerOptions: Choice[];
  slideItems: SlideItem[];
  /** Null until Stream's scenes are known. */
  scenes: readonly StreamSceneChoice[] | null;
}

interface CueTargetFieldProps {
  kind: CueKind;
  payload: CuePayload;
  options: CueTargetOptions;
  onChange: (payload: CuePayload) => void;
}

const LAYERS: Choice[] = [
  { value: 'media', label: 'Media' },
  { value: 'video', label: 'Video' },
  { value: 'content', label: 'Content' },
  { value: 'overlay', label: 'Overlay' },
];
const OUTPUTS: Choice[] = STREAM_OUTPUTS.map((output) => ({ value: output, label: STREAM_OUTPUT_LABELS[output] }));

const byName = ({ id, name }: { id: Id; name: string }): Choice => ({ value: id, label: name });

export function CueTargetField({ kind, payload, options, onChange }: CueTargetFieldProps) {
  // A target that is not chosen, or no longer exists, matches no option and shows this instead.
  const prompt = CUE_TARGET_PROMPTS[kind];
  const assetField = (label: string, choices: Choice[]) => (
    <ChoiceField label={label} value={(payload as { assetId?: Id }).assetId} choices={choices} prompt={prompt} onChange={(assetId) => onChange({ assetId })} />
  );
  switch (kind) {
    case 'overlay.activate':
    case 'overlay.clear':
      return <ChoiceField label="Overlay" value={(payload as { overlayId?: Id }).overlayId} choices={options.overlayOptions} prompt={prompt} onChange={(overlayId) => onChange({ overlayId })} />;
    case 'mediaLayer.set':
      return assetField('Asset', options.mediaLayerOptions);
    case 'video.arm':
      return assetField('Video', options.videoOptions);
    case 'audio.arm':
      return assetField('Audio', options.audioOptions);
    case 'stage.set':
      return <ChoiceField label="Stage" value={(payload as { stageId?: Id }).stageId} choices={options.stageOptions} prompt={prompt} onChange={(stageId) => onChange({ stageId })} />;
    case 'layer.clear':
      return <ChoiceField label="Layer" value={(payload as { layer?: CueClearLayer }).layer ?? 'media'} choices={LAYERS} onChange={(layer) => onChange({ layer: layer as CueClearLayer })} />;
    case 'slide.show': {
      const slideId = (payload as { slideId?: Id }).slideId ?? null;
      const item = options.slideItems.find(({ slideIds }) => slideId !== null && slideIds.includes(slideId));
      return <SlideFields items={options.slideItems.filter(({ slideIds }) => slideIds.length > 0)} itemId={item?.id ?? null} slideId={slideId} onChange={(_itemId, next) => { if (next) onChange({ slideId: next }); }} />;
    }
    case 'timer.start':
    case 'timer.pause':
    case 'timer.reset':
      return <ChoiceField label="Timer" value={(payload as { timerId?: Id }).timerId} choices={options.timerOptions} prompt={prompt} onChange={(timerId) => onChange({ timerId })} />;
    case 'scene.show':
      return <SceneField payload={payload as Partial<StreamSceneTarget>} scenes={options.scenes} prompt={prompt} onChange={onChange} />;
    case 'source.show':
    case 'source.hide':
      return <SourceFields payload={payload as Partial<StreamSourceTarget>} scenes={options.scenes} prompt={prompt} onChange={onChange} />;
    case 'source.mute':
    case 'source.unmute':
      return <SourceFields payload={payload as Partial<StreamSourceTarget>} scenes={options.scenes} prompt={prompt} audible onChange={onChange} />;
    case 'output.start':
    case 'output.stop':
      return <ChoiceField label="Output" value={(payload as { output?: SavedStreamOutput }).output} choices={OUTPUTS} prompt={prompt} onChange={(output) => onChange({ output: output as StreamOutput })} />;
    case 'flow.lifecycle': {
      const { action = 'cancel', target = '*' } = payload as { action?: LifecycleAction; target?: LifecycleTarget };
      return (
        <>
          <InspectorField label="Action">
            <Select value={action} onValueChange={(value: LifecycleAction) => onChange({ action: value, target })}>
              <Select.Option value="cancel" selectedLabel="Cancel">Cancel (stop future work)</Select.Option>
              <Select.Option value="revert" selectedLabel="Revert">Revert (stop + undo effects)</Select.Option>
            </Select>
          </InspectorField>
          <ChoiceField label="Target" value={target} choices={options.automationOptions} prompt="Choose an automation" onChange={(value) => onChange({ action, target: value })} />
        </>
      );
    }
    default:
      return null;
  }
}

function SceneField({ payload, scenes, prompt, onChange }: { payload: Partial<StreamSceneTarget>; scenes: CueTargetOptions['scenes']; prompt?: string; onChange: (payload: CuePayload) => void }) {
  const { sceneId = null, name = null } = payload;
  // Until the scenes are known, the one it was made with is all there is to show.
  const known = scenes ?? (sceneId && name ? [{ id: sceneId, name, sources: [] }] : []);
  return (
    <ChoiceField
      label="Scene"
      value={findNamed(known, sceneId, name)?.id}
      choices={known.map(byName)}
      prompt={prompt}
      onChange={(id) => {
        const scene = known.find((candidate) => candidate.id === id);
        if (scene) onChange({ sceneId: scene.id, name: scene.name });
      }}
    />
  );
}

/** A scene and something in it. Picking a scene picks its first source. */
function SourceFields({ payload, scenes, prompt, audible = false, onChange }: { payload: Partial<StreamSourceTarget>; scenes: CueTargetOptions['scenes']; prompt?: string; audible?: boolean; onChange: (payload: CuePayload) => void }) {
  const target = isSourceTarget(payload) ? payload : null;
  const known = scenes ?? (target ? [{ id: target.sceneId, name: target.sceneName, sources: [{ id: target.sourceId, name: target.name }] }] : []);
  const usable = known
    .map((scene) => ({ ...scene, sources: audible ? scene.sources.filter(({ audio }) => audio !== false) : scene.sources }))
    .filter(({ sources }) => sources.length > 0);
  const found = target && findSource(usable, target);
  const scene = found?.scene ?? (target && findNamed(usable, target.sceneId, target.sceneName));

  function pick(sceneId: Id, sourceId?: Id) {
    const next = usable.find(({ id }) => id === sceneId);
    const source = next?.sources.find(({ id }) => id === sourceId) ?? next?.sources[0];
    if (next && source) onChange({ sceneId: next.id, sceneName: next.name, sourceId: source.id, name: source.name });
  }
  if (usable.length === 0) return <ChoiceField label="Source" value={null} choices={[]} onChange={() => undefined} />;
  return (
    <>
      <ChoiceField label="Scene" value={scene?.id} choices={usable.map(byName)} prompt="Choose a scene" onChange={(id) => pick(id)} />
      {scene && <ChoiceField label="Source" value={found?.source.id} choices={scene.sources.map(byName)} prompt={prompt} onChange={(id) => pick(scene.id, id)} />}
    </>
  );
}
