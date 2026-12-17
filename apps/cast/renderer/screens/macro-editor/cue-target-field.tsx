import type { Id } from '@lumacast/kernel';
import type {
  CueClearLayer,
  CueKind,
  CuePayload,
  LifecycleAction,
  LifecycleTarget,
} from '@lumacast/automation';
import { InspectorField, Select } from '@lumacast/ui';

interface CueTargetOptions {
  overlayOptions: Array<{ value: Id; label: string }>;
  stageOptions: Array<{ value: Id; label: string }>;
  mediaLayerOptions: Array<{ value: Id; label: string }>;
  videoOptions: Array<{ value: Id; label: string }>;
  audioOptions: Array<{ value: Id; label: string }>;
  macroOptions: Array<{ value: string; label: string }>;
}

interface CueTargetFieldProps {
  kind: CueKind;
  payload: CuePayload;
  options: CueTargetOptions;
  onChange: (payload: CuePayload) => void;
}

export function CueTargetField({ kind, payload, options, onChange }: CueTargetFieldProps) {
  if (kind === 'overlay.activate' || kind === 'overlay.clear') {
    return (
      <InspectorField label="Overlay">
        <Select
          value={String((payload as { overlayId?: Id }).overlayId ?? '')}
          onValueChange={(value) => onChange({ overlayId: value })}
        >
          {options.overlayOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </InspectorField>
    );
  }
  if (kind === 'mediaLayer.set') {
    return (
      <InspectorField label="Asset">
        <Select
          value={String((payload as { assetId?: Id }).assetId ?? '')}
          onValueChange={(value) => onChange({ assetId: value })}
        >
          {options.mediaLayerOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </InspectorField>
    );
  }
  if (kind === 'video.arm') {
    return (
      <InspectorField label="Video">
        <Select
          value={String((payload as { assetId?: Id }).assetId ?? '')}
          onValueChange={(value) => onChange({ assetId: value })}
        >
          {options.videoOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </InspectorField>
    );
  }
  if (kind === 'audio.arm') {
    return (
      <InspectorField label="Audio">
        <Select
          value={String((payload as { assetId?: Id }).assetId ?? '')}
          onValueChange={(value) => onChange({ assetId: value })}
        >
          {options.audioOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </InspectorField>
    );
  }
  if (kind === 'stage.set') {
    return (
      <InspectorField label="Stage">
        <Select
          value={String((payload as { stageId?: Id }).stageId ?? '')}
          onValueChange={(value) => onChange({ stageId: value })}
        >
          {options.stageOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </InspectorField>
    );
  }
  if (kind === 'layer.clear') {
    return (
      <InspectorField label="Layer">
        <Select
          value={String((payload as { layer?: CueClearLayer }).layer ?? 'media')}
          onValueChange={(value) => onChange({ layer: value as CueClearLayer })}
        >
          <Select.Option value="media">Media</Select.Option>
          <Select.Option value="video">Video</Select.Option>
          <Select.Option value="content">Content</Select.Option>
          <Select.Option value="overlay">Overlay</Select.Option>
        </Select>
      </InspectorField>
    );
  }
  if (kind === 'flow.lifecycle') {
    const lifecycle = payload as { action?: LifecycleAction; target?: LifecycleTarget };
    const action = lifecycle.action ?? 'cancel';
    const target = lifecycle.target ?? '*';
    return (
      <>
        <InspectorField label="Action">
          <Select
            value={action}
            onValueChange={(value) => onChange({ action: value as LifecycleAction, target })}
          >
            <Select.Option value="cancel" selectedLabel="Cancel">Cancel (stop future work)</Select.Option>
            <Select.Option value="revert" selectedLabel="Revert">Revert (stop + undo effects)</Select.Option>
          </Select>
        </InspectorField>
        <InspectorField label="Target">
          <Select
            value={String(target)}
            onValueChange={(value) => onChange({ action, target: value as LifecycleTarget })}
          >
            {options.macroOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </InspectorField>
      </>
    );
  }
  return null;
}
