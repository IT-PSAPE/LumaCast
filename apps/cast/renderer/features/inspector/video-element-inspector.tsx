import { useEffect, useRef } from 'react';
import type { SlideBackgroundFit, VideoElementPayload } from '@lumacast/composition';
import { readMediaFit } from '@lumacast/composition';
import { Checkbox, InspectorField, InspectorSection, Select } from '@lumacast/ui';
import { FieldInput } from '../../components/form/field';
import { useElements } from '../../contexts/canvas/canvas-context';
import { parseNumber } from '../../utils/slides';

function clampPlaybackRate(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(0.1, value));
}

// A video's sections are about what it is: the preview above its transform, its fit among the media settings and its
// playback last. Each reads the same draft.
function useVideoDraft() {
  const { selectedElement, elementPayloadDraft, setElementPayloadDraft } = useElements();
  const draft = selectedElement?.type === 'video' ? elementPayloadDraft as VideoElementPayload | null : null;

  function updatePayload(patch: Partial<VideoElementPayload>) {
    setElementPayloadDraft((current) => ({ ...(current as VideoElementPayload), ...patch }));
  }

  return { draft, updatePayload };
}

export function VideoPreviewSection() {
  const { draft } = useVideoDraft();
  const previewRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const preview = previewRef.current;
    if (!preview || !draft?.src) return;
    if (preview.dataset.src !== draft.src) {
      preview.src = draft.src;
      preview.dataset.src = draft.src;
      preview.load();
    }
  }, [draft?.src]);

  useEffect(() => {
    const preview = previewRef.current;
    if (!preview || !draft) return;
    preview.loop = draft.loop ?? false;
    preview.muted = draft.muted ?? false;
    preview.playbackRate = draft.playbackRate ?? 1;
  }, [draft]);

  if (!draft) return null;

  return (
    <InspectorSection id="preview">
      <InspectorSection.Header>Preview</InspectorSection.Header>
      <InspectorSection.Body>
        <div className="overflow-hidden rounded-control border border-primary bg-black">
          <video
            ref={previewRef}
            src={draft.src}
            controls
            playsInline
            preload="metadata"
            muted={draft.muted ?? false}
            loop={draft.loop ?? false}
            className="block aspect-video w-full object-contain"
            onLoadedData={(event) => {
              event.currentTarget.playbackRate = draft.playbackRate ?? 1;
            }}
          >
            {/* Operator-supplied media has no caption file; the empty track
                declares that explicitly rather than leaving it undeclared. */}
            <track kind="captions" label="No captions available" />
          </video>
        </div>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

export function VideoMediaSection() {
  const { draft, updatePayload } = useVideoDraft();
  if (!draft) return null;

  return (
    <InspectorSection id="media" disabled={Boolean(draft.locked)}>
      <InspectorSection.Header>Media</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Fit">
          <Select value={readMediaFit('video', draft)} onValueChange={(value) => updatePayload({ fit: value as SlideBackgroundFit })} className="w-full">
            <Select.Option value="cover">Cover</Select.Option>
            <Select.Option value="contain">Contain</Select.Option>
            <Select.Option value="fill">Fill / Stretch</Select.Option>
          </Select>
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

export function VideoPlaybackSection() {
  const { draft, updatePayload } = useVideoDraft();
  if (!draft) return null;

  const locked = Boolean(draft.locked);

  return (
    <InspectorSection id="playback" disabled={locked}>
      <InspectorSection.Header>Playback</InspectorSection.Header>
      <InspectorSection.Body>
        {/* A checkbox is not a native control, so the locked section's fieldset does not reach it. */}
        <InspectorSection.Row>
          <Checkbox disabled={locked} checked={draft.autoplay ?? false} label="Autoplay" onCheckedChange={(checked) => updatePayload({ autoplay: checked })} />
          <Checkbox disabled={locked} checked={draft.loop ?? false} label="Loop" onCheckedChange={(checked) => updatePayload({ loop: checked })} />
          <Checkbox disabled={locked} checked={draft.muted ?? false} label="Mute" onCheckedChange={(checked) => updatePayload({ muted: checked })} />
        </InspectorSection.Row>
        <InspectorField label="Speed">
          <FieldInput
            type="number"
            suffix="×"
            min={0.1}
            max={4}
            step={0.1}
            value={draft.playbackRate ?? 1}
            onChange={(value) => updatePayload({ playbackRate: clampPlaybackRate(parseNumber(value, draft.playbackRate ?? 1)) })}
          />
        </InspectorField>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
