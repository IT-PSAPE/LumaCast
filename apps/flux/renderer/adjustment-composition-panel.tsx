import { RotateCcw, RotateCw, FlipHorizontal2, FlipVertical2 } from "lucide-react";
import { Accordion, Checkbox, Button, Field, Select, Slider, Tabs } from "@lumacast/ui";
import type { AdjustmentsProps, ToolPanelProps } from "./adjustment-types";
import { AdjustmentControls } from "./adjustment-controls";
import { PhotoSelectionHint } from "./adjustment-light-panels";

type CompositionPanelProps = ToolPanelProps &
  Pick<AdjustmentsProps, "aspect" | "onAspect" | "locked" | "onLocked">;

export function CompositionPanel({
  photo,
  controls,
  onAction,
  aspect,
  onAspect,
  locked,
  onLocked,
}: CompositionPanelProps) {
  return (
    <Tabs.Panel value="Composition" className="overflow-auto">
      <PhotoSelectionHint photo={photo} />
      <Accordion
        variant="bordered"
        size="sm"
        defaultValue={["Composition", "Lens correction"]}
      >
        <CropCompositionSection
          controls={controls}
          aspect={aspect}
          onAspect={onAspect}
          locked={locked}
          onLocked={onLocked}
        />
        <LensCorrectionSection photo={photo} controls={controls} onAction={onAction} />
      </Accordion>
    </Tabs.Panel>
  );
}

function CropCompositionSection({
  controls,
  aspect,
  onAspect,
  locked,
  onLocked,
}: Omit<CompositionPanelProps, "photo" | "onAction">) {
  const { recipe, disabled, readOnly, interactionKey, onCancel, onChange, onCommitValue, onCommit } = controls;
  const off = disabled || readOnly;
  return (
    <Accordion.Item value="Composition">
      <Accordion.Header>Composition</Accordion.Header>
      <Accordion.Panel>
        <div className="flex gap-1.5 pb-2.5">
          <Button.Icon
            size="sm"
            aria-label="Rotate left"
            title="Rotate left"
            disabled={off}
            onClick={() =>
              onCommit({ rotation: ((recipe?.rotation ?? 0) + 3) % 4 })
            }
          >
            <RotateCcw size={16} />
          </Button.Icon>
          <Button.Icon
            size="sm"
            aria-label="Rotate right"
            title="Rotate right"
            disabled={off}
            onClick={() =>
              onCommit({ rotation: ((recipe?.rotation ?? 0) + 1) % 4 })
            }
          >
            <RotateCw size={16} />
          </Button.Icon>
          <Button.Icon
            size="sm"
            aria-label="Flip horizontal"
            title="Flip horizontal"
            disabled={off}
            onClick={() => onCommit({ flipX: !recipe?.flipX })}
          >
            <FlipHorizontal2 size={16} />
          </Button.Icon>
          <Button.Icon
            size="sm"
            aria-label="Flip vertical"
            title="Flip vertical"
            disabled={off}
            onClick={() => onCommit({ flipY: !recipe?.flipY })}
          >
            <FlipVertical2 size={16} />
          </Button.Icon>
        </div>
        <div className="adjustment my-1">
          <Field disabled={disabled}>
            <Field.Label>Straighten</Field.Label>
            <Slider
              size="sm"
              min={-45}
              max={45}
              step={0.1}
              disabled={disabled}
              readOnly={readOnly}
              interactionKey={interactionKey}
              onCancel={onCancel}
              value={recipe?.straighten ?? 0}
              onValueChange={(value) => onChange("straighten", value)}
              onCommit={(value) => onCommitValue("straighten", value)}
            >
              <Slider.Value>{(recipe?.straighten ?? 0).toFixed(1)}°</Slider.Value>
            </Slider>
          </Field>
        </div>
        <Field labelPlacement="inline" disabled={off} className="mb-2.5">
          <Field.Label>Crop ratio</Field.Label>
          <Select
            size="sm"
            disabled={off}
            value={aspect}
            onValueChange={onAspect}
            options={[
              { value: "free", label: "Free" },
              { value: "original", label: "Original" },
              { value: "1", label: "1:1" },
              { value: "1.5", label: "3:2" },
              { value: "1.333333333", label: "4:3" },
              { value: "1.777777778", label: "16:9" },
              { value: "0.8", label: "4:5" },
            ]}
          />
        </Field>
        <Checkbox
          className="my-2.5"
          label="Lock aspect ratio"
          disabled={off}
          checked={locked}
          onCheckedChange={onLocked}
        />
        <p className="pb-2 text-tertiary text-caption">
          Drag crop edges or corners. Rotation keeps the frame inside your photo.
        </p>
        <Button
          size="sm"
          fullWidth
          disabled={off || !recipe?.crop}
          onClick={() => onCommit({ crop: null })}
        >
          Reset crop
        </Button>
      </Accordion.Panel>
    </Accordion.Item>
  );
}

function LensCorrectionSection({ photo, controls, onAction }: ToolPanelProps) {
  const { recipe, disabled, readOnly, onCommit } = controls;
  return (
    <Accordion.Item value="Lens correction">
      <Accordion.Header>
        Lens correction
        <Accordion.Actions>
          <Button
            size="xs"
            variant="outline"
            aria-label="Auto lens correction"
            title="Auto lens correction"
            disabled={disabled || readOnly || photo?.missing}
            onClick={() => onAction("auto_lens_correction")}
          >
            Auto
          </Button>
        </Accordion.Actions>
      </Accordion.Header>
      <Accordion.Panel>
        {recipe?.lensProfile ? (
          <dl className="mb-2 grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 text-annotation [&_dd]:m-0 [&_dd]:text-secondary [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-tertiary">
            <dt>Profile</dt>
            <dd>{recipe.lensProfile.name}</dd>
            <dt>Focal length</dt>
            <dd>{Number(recipe.lensProfile.focal.toFixed(1))} mm</dd>
            <dt>Source</dt>
            <dd>{recipe.lensProfile.source}</dd>
          </dl>
        ) : (
          <p className="mb-2 text-tertiary text-annotation">No matched profile</p>
        )}
        {recipe?.lensProfile && (
          <Button
            size="sm"
            className="mb-2 ml-auto flex w-fit"
            disabled={disabled || readOnly}
            onClick={() => onCommit({ lensProfile: null })}
          >
            Remove profile
          </Button>
        )}
        <AdjustmentControls group="Lens correction" controls={controls} />
      </Accordion.Panel>
    </Accordion.Item>
  );
}
