import type { AdjustmentKey, Photo, Recipe } from "@lumacast/photo-model";
import type { HistogramData, PixelReadout } from "./histogram-data";

export interface AdjustmentsProps {
  histogramData: HistogramData | null;
  pixelSample: PixelReadout;
  clipping: { shadows: boolean; highlights: boolean };
  onClipping: (kind: "shadows" | "highlights") => void;
  onClipHover: (kind: "shadows" | "highlights" | null) => void;
  tab: string;
  onTab: (tab: string) => void;
  aspect: string;
  onAspect: (value: string) => void;
  locked: boolean;
  onLocked: (value: boolean) => void;
  photo?: Photo;
  recipe?: Recipe;
  onDraft: (r: Recipe | null, photoId?: string, revision?: number) => void;
  onCommit: (
    patch: Partial<Recipe>,
    revision?: number,
    photoId?: string,
  ) => void;
  onAction: (name: string) => void;
  copied: boolean;
  busy: boolean;
}

export type NumericAdjustmentKey = AdjustmentKey | "straighten";

export interface RecipeControls {
  recipe?: Recipe;
  disabled: boolean;
  readOnly: boolean;
  interactionKey?: string;
  onCancel: () => void;
  onChange: (key: NumericAdjustmentKey, value: number) => void;
  onCommitValue: (key: NumericAdjustmentKey, value: number) => void;
  onCommit: AdjustmentsProps["onCommit"];
}

export interface ToolPanelProps {
  photo?: Photo;
  controls: RecipeControls;
  onAction: AdjustmentsProps["onAction"];
}
