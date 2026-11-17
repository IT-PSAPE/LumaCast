import { Accordion, Button, Tabs } from "@lumacast/ui";
import type { AdjustmentsProps, ToolPanelProps } from "./adjustment-types";
import { AdjustmentControls } from "./adjustment-controls";

export function PhotoSelectionHint({ photo }: Pick<AdjustmentsProps, "photo">) {
  return !photo ? (
    <p className="p-3 text-tertiary label-xs">
      Select a photo to adjust light, color, and composition.
    </p>
  ) : null;
}

export function AdjustmentsPanel({ photo, controls, onAction }: ToolPanelProps) {
  return (
    <Tabs.Panel value="Adjustments" className="overflow-auto">
      <PhotoSelectionHint photo={photo} />
      <Accordion variant="bordered" size="sm" defaultValue={["Light", "Color"]}>
        <LightSection photo={photo} controls={controls} onAction={onAction} />
        <ColorSection controls={controls} />
        <DetailSection controls={controls} />
      </Accordion>
    </Tabs.Panel>
  );
}

function LightSection({ photo, controls, onAction }: ToolPanelProps) {
  return (
    <Accordion.Item value="Light">
      <Accordion.Header>
        Light
        <Accordion.Actions>
          <Button
            size="xs"
            variant="outline"
            aria-label="Auto light"
            title="Auto light"
            disabled={controls.disabled || controls.readOnly || photo?.missing}
            onClick={() => onAction("auto_adjust")}
          >
            Auto
          </Button>
        </Accordion.Actions>
      </Accordion.Header>
      <Accordion.Panel>
        <AdjustmentControls group="Light" controls={controls} />
      </Accordion.Panel>
    </Accordion.Item>
  );
}

function ColorSection({ controls }: Pick<ToolPanelProps, "controls">) {
  return (
    <Accordion.Item value="Color">
      <Accordion.Header>Color</Accordion.Header>
      <Accordion.Panel>
        <AdjustmentControls group="Color" controls={controls} />
      </Accordion.Panel>
    </Accordion.Item>
  );
}

function DetailSection({ controls }: Pick<ToolPanelProps, "controls">) {
  return (
    <Accordion.Item value="Detail">
      <Accordion.Header>Details</Accordion.Header>
      <Accordion.Panel>
        <p className="pb-2 text-tertiary text-caption">
          Noise reduction preserves edges. Use 1:1 to judge fine detail.
        </p>
        <AdjustmentControls group="Detail" controls={controls} />
      </Accordion.Panel>
    </Accordion.Item>
  );
}
