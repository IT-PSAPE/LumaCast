import { formatBytes } from "@lumacast/kernel";
import { type Photo } from "@lumacast/photo-model";
import { Accordion, Button, Tabs } from "@lumacast/ui";
import type { AdjustmentsProps, ToolPanelProps } from "./adjustment-types";
import { PhotoSelectionHint } from "./adjustment-light-panels";

export function InfoPanel({
  photo,
  onAction,
}: Pick<ToolPanelProps, "photo" | "onAction">) {
  return (
    <Tabs.Panel value="Info" className="overflow-auto">
      <PhotoSelectionHint photo={photo} />
      <Accordion variant="bordered" size="sm" defaultValue={["File information"]}>
        {photo && <FileInformationSection photo={photo} onAction={onAction} />}
      </Accordion>
    </Tabs.Panel>
  );
}

function fileMetadataRows(metadata: Photo["metadata"]) {
  const { "Camera make": make, "Camera model": model, ...details } = metadata ?? {};
  const cameraMake = make?.trim().replace(/\s+/g, " ");
  const cameraModel = model?.trim().replace(/\s+/g, " ");
  const cameraName = cameraMake || cameraModel;

  if (cameraMake && cameraModel) {
    const includesMake = `${cameraModel.toLowerCase()} `.startsWith(
      `${cameraMake.toLowerCase()} `,
    );
    details.Camera = includesMake ? cameraModel : `${cameraMake} ${cameraModel}`;
  } else if (!details.Camera && cameraName) {
    details.Camera = cameraName;
  }

  return Object.entries(details);
}

function FileInformationSection({
  photo,
  onAction,
}: {
  photo: Photo;
  onAction: AdjustmentsProps["onAction"];
}) {
  return (
    <Accordion.Item value="File information">
      <Accordion.Header>File information</Accordion.Header>
      <Accordion.Panel>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 text-caption [&>div]:contents [&_dd]:m-0 [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-tertiary">
          <dt>Name</dt>
          <dd>{photo.name}</dd>
          <dt>Dimensions</dt>
          <dd>
            {photo.width} × {photo.height}
          </dd>
          <dt>Format</dt>
          <dd>{photo.format.toUpperCase()}</dd>
          <dt>Size</dt>
          <dd>{formatBytes(photo.size)}</dd>
          <dt>Folder</dt>
          <dd>{photo.folder}</dd>
          {fileMetadataRows(photo.metadata).map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <Button size="sm" fullWidth className="mt-2" onClick={() => onAction("relink")}>
          Relink original file
        </Button>
      </Accordion.Panel>
    </Accordion.Item>
  );
}
