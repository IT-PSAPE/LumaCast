import { Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import type { MediaAsset, SlideBackground, SlideBackgroundFit, SlideGradient } from '@lumacast/composition';
import { FieldInput } from '@renderer/components/form/field';
import { Button, ColorField, Field, InspectorField, InspectorSection, Select, Plus } from '@lumacast/ui';
import { MediaPickerDialog, type MediaPickerAssetKind } from '@renderer/components/overlays/media-picker-dialog';
import { useElements } from '@renderer/contexts/canvas/canvas-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { parseNumber } from '@renderer/utils/slides';

type BackgroundKind = 'none' | 'color' | 'gradient' | 'image' | 'video';

const DEFAULT_GRADIENT: SlideGradient = {
  kind: 'linear',
  angle: 90,
  stops: [
    { color: '#000000FF', position: 0 },
    { color: '#FFFFFFFF', position: 100 },
  ],
};

interface BackgroundControlsProps {
  title: string;
  background: SlideBackground | null;
  onChange: (next: SlideBackground | null) => void;
}

// Shared background editor used by the slide, theme, overlay and stage
// inspectors. The owner decides how `onChange` persists.
export function BackgroundControls({ title, background, onChange }: BackgroundControlsProps) {
  const { mediaAssets } = useProjectContent();
  const { importMedia } = useElements();
  const [pickerKind, setPickerKind] = useState<MediaPickerAssetKind | null>(null);

  const kind: BackgroundKind = background?.type ?? 'none';

  function handleKindChange(value: string) {
    const nextKind = value as BackgroundKind;
    if (nextKind === kind) return;
    if (nextKind === 'none') return onChange(null);
    if (nextKind === 'color') return onChange({ type: 'color', color: background?.type === 'color' ? background.color : '#000000FF' });
    if (nextKind === 'gradient') return onChange({ type: 'gradient', gradient: background?.type === 'gradient' ? background.gradient : DEFAULT_GRADIENT });
    setPickerKind(nextKind === 'image' ? 'image' : 'video');
  }

  function handleMediaConfirm(selected: MediaAsset[]) {
    const asset = selected[0];
    const wantKind = pickerKind;
    setPickerKind(null);
    if (!asset || !wantKind) return;
    const fit: SlideBackgroundFit = wantKind === 'video'
      ? 'contain'
      : background?.type === 'image'
        ? background.fit
        : 'cover';
    onChange({ type: wantKind, mediaAssetId: asset.id, src: asset.src, fit });
  }

  function updateGradient(patch: Partial<SlideGradient>) {
    if (background?.type !== 'gradient') return;
    onChange({ type: 'gradient', gradient: { ...background.gradient, ...patch } });
  }

  function updateStop(index: number, patch: Partial<SlideGradient['stops'][number]>) {
    if (background?.type !== 'gradient') return;
    updateGradient({ stops: background.gradient.stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)) });
  }

  function addStop() {
    if (background?.type !== 'gradient') return;
    updateGradient({ stops: [...background.gradient.stops, { color: '#FFFFFFFF', position: 50 }] });
  }

  function removeStop(index: number) {
    if (background?.type !== 'gradient' || background.gradient.stops.length <= 2) return;
    updateGradient({ stops: background.gradient.stops.filter((_, i) => i !== index) });
  }

  return (
    <InspectorSection id="background">
      <InspectorSection.Header>{title}</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Type">
          <Select value={kind} onValueChange={handleKindChange} className="w-full">
            <Select.Option value="none">None</Select.Option>
            <Select.Option value="color">Solid color</Select.Option>
            <Select.Option value="gradient">Gradient</Select.Option>
            <Select.Option value="image">Image</Select.Option>
            <Select.Option value="video">Video</Select.Option>
          </Select>
        </InspectorField>

        {background?.type === 'color' ? (
          <InspectorField label="Color">
            <ColorField value={background.color} onValueChange={(color) => onChange({ type: 'color', color })} />
          </InspectorField>
        ) : null}

        {background?.type === 'gradient' ? (
          <>
            <InspectorSection.Row columns={2}>
              <Field labelPlacement="hidden">
                <Field.Label>Gradient type</Field.Label>
                <Select
                  value={background.gradient.kind}
                  onValueChange={(value) => updateGradient({ kind: value as SlideGradient['kind'] })}
                  className="w-full"
                >
                  <Select.Option value="linear">Linear</Select.Option>
                  <Select.Option value="radial">Radial</Select.Option>
                </Select>
              </Field>
              {background.gradient.kind === 'linear' ? (
                <FieldInput
                  type="number"
                  suffix="°"
                  ariaLabel="Gradient angle"
                  value={background.gradient.angle ?? 0}
                  onChange={(value) => updateGradient({ angle: parseNumber(value, background.gradient.angle ?? 0) })}
                />
              ) : null}
            </InspectorSection.Row>
            {background.gradient.stops.map((stop, index) => (
              <InspectorSection.Row key={index}>
                <Field labelPlacement="hidden" className="min-w-0 flex-1">
                  <Field.Label>{`Gradient stop ${index + 1} color`}</Field.Label>
                  <ColorField value={stop.color} onValueChange={(color) => updateStop(index, { color })} />
                </Field>
                <FieldInput
                  type="number"
                  suffix="%"
                  ariaLabel={`Gradient stop ${index + 1} position`}
                  className="w-20 shrink-0"
                  value={stop.position}
                  onChange={(value) => updateStop(index, { position: Math.min(100, Math.max(0, parseNumber(value, stop.position))) })}
                />
                <Button.Icon
                  variant="ghost"
                  size="md"
                  label="Remove stop"
                  onClick={() => removeStop(index)}
                  disabled={background.gradient.stops.length <= 2}
                >
                  <Trash className="size-icon-md" />
                </Button.Icon>
              </InspectorSection.Row>
            ))}
            <Button fullWidth onClick={addStop}>
              <Plus className="size-icon-md" /> Add stop
            </Button>
          </>
        ) : null}

        {background?.type === 'image' || background?.type === 'video' ? (
          <>
            <InspectorField label="Fit">
              <Select
                value={background.fit}
                onValueChange={(value) => onChange({ ...background, fit: value as SlideBackgroundFit })}
                className="w-full"
              >
                <Select.Option value="cover">Cover</Select.Option>
                <Select.Option value="contain">Contain</Select.Option>
                <Select.Option value="fill">Fill / Stretch</Select.Option>
              </Select>
            </InspectorField>
            <Button fullWidth onClick={() => setPickerKind(background.type === 'image' ? 'image' : 'video')}>
              Replace {background.type}…
            </Button>
          </>
        ) : null}
      </InspectorSection.Body>

      {pickerKind ? (
        <MediaPickerDialog
          assets={mediaAssets}
          kind={pickerKind}
          onConfirm={handleMediaConfirm}
          onClose={() => setPickerKind(null)}
          onImportAssets={(files, kind) => importMedia(files, kind, { rejectOnNoImports: true })}
        />
      ) : null}
    </InspectorSection>
  );
}
