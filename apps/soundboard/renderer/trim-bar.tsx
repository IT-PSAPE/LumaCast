import { useRef, type PointerEvent } from "react";
import { RangeSlider, type RangeSliderProps } from "@lumacast/ui";

// Trim bar (Figma App patterns 85:12807): a RangeSlider whose track is also a scrub surface, with a
// playhead marker. The library RangeSlider only edits the in/out range; the playhead and seeking live here.
// Pressing the track outside the filled region scrubs; a click (no drag) inside it seeks; dragging inside it
// still moves the range through the slider; handles keep their own gesture. Left-to-right only. The playhead and
// scrubbing use the same 8px-inset travel as the handles, so the playhead lines up with them at every position.

const CLICK_SLOP_PX = 3;
// The handles stop this far short of each end of the bar, so values map onto the bar minus this inset on both sides.
const INSET_PX = 8;

export interface TrimBarProps extends Omit<RangeSliderProps, "className"> {
  /** Reports a playhead position while scrubbing or after a click inside the filled region. */
  onSeek: (value: number) => void;
  /** Playhead position in value units; hidden when null or the bar is disabled. */
  position: number | null;
}

type Press = { pointerId: number; originX: number; scrub: boolean; changed: boolean };

export function TrimBar({ onSeek, position, onValueChange, disabled, ...slider }: TrimBarProps) {
  const { min = 0, max = 100, value } = slider;
  const press = useRef<Press | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);

  function valueAt(clientX: number) {
    const box = wrapper.current?.getBoundingClientRect();
    if (!box || box.width <= INSET_PX * 2) return null;
    return min + Math.min(1, Math.max(0, (clientX - box.left - INSET_PX) / (box.width - INSET_PX * 2))) * (max - min);
  }

  function onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || !event.isPrimary || press.current) return;
    if (event.target instanceof Element && event.target.closest("[data-index]")) return;
    const at = valueAt(event.clientX);
    if (at === null) return;
    // The fill reaches 8px past each handle, so a press on the slider's own drag surface counts as inside.
    const inside = (event.target instanceof Element && event.target.closest("[data-range-drag]") !== null) || (at >= value[0] && at <= value[1]);
    press.current = { pointerId: event.pointerId, originX: event.clientX, scrub: !inside, changed: false };
    if (inside) return;
    // Outside the fill the slider would move the nearest handle; this press is a scrub instead.
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    onSeek(at);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = press.current;
    if (!current?.scrub || current.pointerId !== event.pointerId) return;
    const at = valueAt(event.clientX);
    if (at !== null) onSeek(at);
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = press.current;
    if (!current || current.pointerId !== event.pointerId) return;
    press.current = null;
    if (current.scrub) { event.currentTarget.releasePointerCapture?.(event.pointerId); return; }
    if (current.changed || Math.abs(event.clientX - current.originX) >= CLICK_SLOP_PX) return;
    const at = valueAt(event.clientX);
    if (at !== null) onSeek(Math.min(value[1], Math.max(value[0], at)));
  }

  function onPointerCancel(event: PointerEvent<HTMLDivElement>) {
    if (press.current?.pointerId === event.pointerId) press.current = null;
  }

  const showPlayhead = !disabled && position !== null && Number.isFinite(position) && max > min;

  return (
    <div
      ref={wrapper}
      className="relative h-control-sm min-w-0 flex-1"
      onPointerDownCapture={onPointerDownCapture}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
    >
      <RangeSlider
        {...slider}
        disabled={disabled}
        className="absolute inset-0"
        onValueChange={(next) => {
          if (press.current) press.current.changed = true;
          onValueChange(next);
        }}
      />
      {showPlayhead ? (
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0" style={{ insetInline: INSET_PX }}>
          <span
            data-trim-playhead=""
            className="absolute top-1/2 z-0 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-hairline bg-current text-primary"
            style={{ left: `${Math.min(100, Math.max(0, ((position - min) / (max - min)) * 100))}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
