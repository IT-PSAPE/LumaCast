import { Maximize, ZoomIn, ZoomOut, Columns2, ChevronLeft, ChevronRight, Undo2, Redo2, RefreshCcw } from "lucide-react";
import type { Photo } from "@lumacast/photo-model";
import { Button, Toolbar } from "@lumacast/ui";
import { primaryShortcutLabel } from "./shortcuts";

interface ViewerToolbarProps {
  photo: Photo;
  busy: boolean;
  canPrevious: boolean;
  canNext: boolean;
  previous: () => void;
  next: () => void;
  compare: boolean;
  zoom: number;
  /** Zoom and 1:1 are unavailable while cropping or comparing. */
  zoomDisabled: boolean;
  onAction: (name: string) => void;
  onToggleCompare: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onActualSize: () => void;
  onFit: () => void;
}

/** Undo/redo/reset, photo stepping, compare, zoom and fit for the editor viewer. */
export function ViewerToolbar({
  photo, busy, canPrevious, canNext, previous, next, compare, zoom, zoomDisabled,
  onAction, onToggleCompare, onZoomOut, onZoomIn, onActualSize, onFit,
}: ViewerToolbarProps) {
  return (
    <Toolbar size="sm" label="Viewer tools">
      <Toolbar.Group label="Edit history">
          <Button.Icon
            size="sm"
            title={`Undo (${primaryShortcutLabel(window.lumaflux?.platform, "Z")})`}
            aria-label="Undo"
            disabled={!photo.history.length || busy}
            onClick={() => onAction("undo")}
          >
            <Undo2 size={14} />
          </Button.Icon>
          <Button.Icon
            size="sm"
            title={`Redo (${primaryShortcutLabel(window.lumaflux?.platform, "Z", true)})`}
            aria-label="Redo"
            disabled={!photo.future.length || busy}
            onClick={() => onAction("redo")}
          >
            <Redo2 size={14} />
          </Button.Icon>
          <Button.Icon
            size="sm"
            title="Reset edits"
            aria-label="Reset edits"
            disabled={busy}
            onClick={() => onAction("reset_edits")}
          >
            <RefreshCcw size={14} />
          </Button.Icon>
        </Toolbar.Group>
        <Button.Icon
          size="sm"
          aria-label="Previous photo"
          disabled={!canPrevious}
          onClick={previous}
        >
          <ChevronLeft size={14} />
        </Button.Icon>
        <Button.Icon size="sm" aria-label="Next photo" disabled={!canNext} onClick={next}>
          <ChevronRight size={14} />
        </Button.Icon>
      <Toolbar.Spacer />
        <Button
          size="sm"
          pressed={compare}
          onClick={onToggleCompare}
        >
          <Columns2 size={13} />
          Compare
        </Button>
        <Button.Icon
          size="sm"
          aria-label="Zoom out"
          disabled={zoomDisabled}
          onClick={onZoomOut}
        >
          <ZoomOut size={14} />
        </Button.Icon>
        <span className="min-w-9 text-center text-tertiary tabular-nums text-annotation">{Math.round(zoom * 100)}%</span>
        <Button.Icon
          size="sm"
          aria-label="Zoom in"
          disabled={zoomDisabled}
          onClick={onZoomIn}
        >
          <ZoomIn size={14} />
        </Button.Icon>
        <Button size="sm" disabled={zoomDisabled} onClick={onActualSize}>
          1:1
        </Button>
        <Button size="sm" onClick={onFit}>
          <Maximize size={13} />
          Fit
        </Button>
      </Toolbar>
  );
}
