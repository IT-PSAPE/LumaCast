import type { Id } from '@lumacast/kernel';
import type {
  CueClearLayer,
  CueKind,
  CuePayload,
  LifecycleAction,
  LifecycleTarget,
} from '@lumacast/automation';
import { Select, Field } from '@lumacast/ui';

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
      <Field>
        <Field.Label>Overlay</Field.Label>
        <Select
          value={String((payload as { overlayId?: Id }).overlayId ?? '')}
          onValueChange={(value) => onChange({ overlayId: value })}
          className="col-span-full"
        >
          {options.overlayOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
    );
  }
  if (kind === 'mediaLayer.set') {
    return (
      <Field>
        <Field.Label>Asset</Field.Label>
        <Select
          value={String((payload as { assetId?: Id }).assetId ?? '')}
          onValueChange={(value) => onChange({ assetId: value })}
          className="col-span-full"
        >
          {options.mediaLayerOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
    );
  }
  if (kind === 'video.arm') {
    return (
      <Field>
        <Field.Label>Video</Field.Label>
        <Select
          value={String((payload as { assetId?: Id }).assetId ?? '')}
          onValueChange={(value) => onChange({ assetId: value })}
          className="col-span-full"
        >
          {options.videoOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
    );
  }
  if (kind === 'audio.arm') {
    return (
      <Field>
        <Field.Label>Audio</Field.Label>
        <Select
          value={String((payload as { assetId?: Id }).assetId ?? '')}
          onValueChange={(value) => onChange({ assetId: value })}
          className="col-span-full"
        >
          {options.audioOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
    );
  }
  if (kind === 'stage.set') {
    return (
      <Field>
        <Field.Label>Stage</Field.Label>
        <Select
          value={String((payload as { stageId?: Id }).stageId ?? '')}
          onValueChange={(value) => onChange({ stageId: value })}
          className="col-span-full"
        >
          {options.stageOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
    );
  }
  if (kind === 'layer.clear') {
    return (
      <Field>
        <Field.Label>Layer</Field.Label>
        <Select
          value={String((payload as { layer?: CueClearLayer }).layer ?? 'media')}
          onValueChange={(value) => onChange({ layer: value as CueClearLayer })}
          className="col-span-full"
        >
          <Select.Option value="media">Media</Select.Option>
          <Select.Option value="video">Video</Select.Option>
          <Select.Option value="content">Content</Select.Option>
          <Select.Option value="overlay">Overlay</Select.Option>
        </Select>
      </Field>
    );
  }
  if (kind === 'flow.lifecycle') {
    const lifecycle = payload as { action?: LifecycleAction; target?: LifecycleTarget };
    const action = lifecycle.action ?? 'cancel';
    const target = lifecycle.target ?? '*';
    return (
      <>
        <Field>
          <Field.Label>Action</Field.Label>
          <Select
            value={action}
            onValueChange={(value) => onChange({ action: value as LifecycleAction, target })}
            className="col-span-full"
          >
            <Select.Option value="cancel">Cancel (stop future work)</Select.Option>
            <Select.Option value="revert">Revert (stop + undo effects)</Select.Option>
          </Select>
        </Field>
        <Field>
          <Field.Label>Target</Field.Label>
          <Select
            value={String(target)}
            onValueChange={(value) => onChange({ action, target: value as LifecycleTarget })}
            className="col-span-full"
          >
            {options.macroOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </Field>
      </>
    );
  }
  return <div className="text-body-sm text-tertiary">No target needed for this cue.</div>;
}
