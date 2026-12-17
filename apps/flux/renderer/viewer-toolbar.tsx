import { ArrowsOut, MagnifyingGlassPlus, MagnifyingGlassMinus, Columns, CaretLeft, CaretRight, ArrowUUpLeft, ArrowUUpRight, ArrowsCounterClockwise } from '@phosphor-icons/react';
import type { Photo } from "@lumacast/photo-model";
import { Toolbar } from "@lumacast/ui";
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
        <Toolbar.Button
          icon
          size="md"
          title={`Undo (${primaryShortcutLabel(window.lumaflux?.platform, "Z")})`}
          aria-label="Undo"
          disabled={!photo.history.length || busy}
          onClick={() => onAction("undo")}
        >
          <ArrowUUpLeft size={14} />
        </Toolbar.Button>
        <Toolbar.Button
          icon
          size="md"
          title={`Redo (${primaryShortcutLabel(window.lumaflux?.platform, "Z", true)})`}
          aria-label="Redo"
          disabled={!photo.future.length || busy}
          onClick={() => onAction("redo")}
        >
          <ArrowUUpRight size={14} />
        </Toolbar.Button>
        <Toolbar.Button
          icon
          size="md"
          title="Reset edits"
          aria-label="Reset edits"
          disabled={busy}
          onClick={() => onAction("reset_edits")}
        >
          <ArrowsCounterClockwise size={14} />
        </Toolbar.Button>
      </Toolbar.Group>
      <Toolbar.Button
        icon
        size="md"
        aria-label="Previous photo"
        disabled={!canPrevious}
        onClick={previous}
      >
        <CaretLeft size={14} />
      </Toolbar.Button>
      <Toolbar.Button icon size="md" aria-label="Next photo" disabled={!canNext} onClick={next}>
        <CaretRight size={14} />
      </Toolbar.Button>
      <Toolbar.Spacer />
      <Toolbar.Button size="md" pressed={compare} onClick={onToggleCompare}>
        <Columns size={13} />
        Compare
      </Toolbar.Button>
      <Toolbar.Button icon size="md" aria-label="Zoom out" disabled={zoomDisabled} onClick={onZoomOut}>
        <MagnifyingGlassMinus size={14} />
      </Toolbar.Button>
      <span className="min-w-9 text-center text-tertiary tabular-nums text-caption">{Math.round(zoom * 100)}%</span>
      <Toolbar.Button icon size="md" aria-label="Zoom in" disabled={zoomDisabled} onClick={onZoomIn}>
        <MagnifyingGlassPlus size={14} />
      </Toolbar.Button>
      <Toolbar.Button size="md" disabled={zoomDisabled} onClick={onActualSize}>
        1:1
      </Toolbar.Button>
      <Toolbar.Button size="md" onClick={onFit}>
        <ArrowsOut size={13} />
        Fit
      </Toolbar.Button>
    </Toolbar>
  );
}
