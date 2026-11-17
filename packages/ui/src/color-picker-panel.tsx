import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { ColorSlider } from './color-slider';
import { normalizeHex } from './color-hex';
import { TextField } from './text-field';
import { Field } from './field';

// The built-in popover content of `ColorField`: a saturation/value area, hue
// and (optional) alpha sliders, a hex entry and, where the platform offers the
// EyeDropper API, a screen eyedropper. Hue/saturation/value are kept as state
// (not re-derived from the hex) so dragging to black or grey does not lose the
// hue the user was working with.

interface Hsv {
  h: number; // 0-360
  s: number; // 0-1
  v: number; // 0-1
}

function hexToHsv(hex: string): Hsv {
  const n = normalizeHex(hex, true) ?? '#000000';
  const r = parseInt(n.slice(1, 3), 16) / 255;
  const g = parseInt(n.slice(3, 5), 16) / 255;
  const b = parseInt(n.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const hex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${hex(f(5))}${hex(f(3))}${hex(f(1))}`;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

interface EyeDropperLike {
  open: (options?: { signal?: AbortSignal }) => Promise<{ sRGBHex: string }>;
}
type EyeDropperCtor = new () => EyeDropperLike;

function eyeDropperCtor(): EyeDropperCtor | undefined {
  return typeof window === 'undefined' ? undefined : (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
}

export interface ColorPickerPanelProps {
  /** `#RRGGBB` or `#RRGGBBAA`. */
  value: string;
  onValueChange: (value: string) => void;
  allowAlpha: boolean;
  label: string;
}

export function ColorPickerPanel({ value, onValueChange, allowAlpha, label }: ColorPickerPanelProps): ReactElement {
  const parsed = normalizeHex(value, true) ?? '#000000';
  const incomingAlpha = allowAlpha && parsed.length === 9 ? parseInt(parsed.slice(7), 16) / 255 : 1;
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(parsed));
  const [alpha, setAlpha] = useState(incomingAlpha);
  const [hexRevision, setHexRevision] = useState(0);
  const lastEmitted = useRef(parsed);
  const area = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);
  const EyeDropper = eyeDropperCtor();

  // Follow external changes (typed hex, undo, other controls) but not our own emissions.
  useEffect(() => {
    if (parsed === lastEmitted.current) return;
    lastEmitted.current = parsed;
    const next = hexToHsv(parsed);
    // Keep the working hue when the new colour has none (grey/black/white).
    setHsv((prev) => (next.s === 0 || next.v === 0 ? { h: prev.h, s: next.s, v: next.v } : next));
    setAlpha(allowAlpha && parsed.length === 9 ? parseInt(parsed.slice(7), 16) / 255 : 1);
  }, [parsed, allowAlpha]);

  // Hand focus to the colour area when the popover opens so the keyboard can drive it.
  useEffect(() => {
    area.current?.focus({ preventScroll: true });
  }, []);

  function emit(nextHsv: Hsv, nextAlpha: number) {
    const rgb = hsvToHex(nextHsv);
    const out = allowAlpha && nextAlpha < 1 ? rgb + Math.round(nextAlpha * 255).toString(16).padStart(2, '0') : rgb;
    setHsv(nextHsv);
    setAlpha(nextAlpha);
    lastEmitted.current = out;
    if (out !== parsed) onValueChange(out);
  }

  function pointTo(event: { clientX: number; clientY: number }) {
    const rect = area.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    emit({ ...hsv, s: clamp01((event.clientX - rect.left) / rect.width), v: clamp01(1 - (event.clientY - rect.top) / rect.height) }, alpha);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    area.current?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragging.current = event.pointerId;
    pointTo(event);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (dragging.current === event.pointerId) pointTo(event);
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (dragging.current !== event.pointerId) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 0.1 : 0.01;
    let { s, v } = hsv;
    switch (event.key) {
      case 'ArrowLeft': s -= step; break;
      case 'ArrowRight': s += step; break;
      case 'ArrowUp': v += step; break;
      case 'ArrowDown': v -= step; break;
      case 'PageUp': v += 0.1; break;
      case 'PageDown': v -= 0.1; break;
      case 'Home': s = 0; break;
      case 'End': s = 1; break;
      default: return;
    }
    event.preventDefault();
    emit({ h: hsv.h, s: clamp01(s), v: clamp01(v) }, alpha);
  }

  async function pickFromScreen() {
    if (!EyeDropper) return;
    try {
      const { sRGBHex } = await new EyeDropper().open();
      const next = normalizeHex(sRGBHex, false);
      if (!next) return;
      emit(hexToHsv(next), alpha);
    } catch {
      // The user dismissed the eyedropper (AbortError); nothing to change.
    }
  }

  const sPct = Math.round(hsv.s * 100);
  const vPct = Math.round(hsv.v * 100);
  const rgbHex = hsvToHex(hsv);

  return (
    <div role="group" aria-label={`${label} picker`} className="flex w-56 flex-col gap-2">
      <div
        ref={area}
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={sPct}
        aria-valuetext={`Saturation ${sPct} percent, brightness ${vPct} percent`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onKeyDown={handleKeyDown}
        className="relative h-32 w-full cursor-crosshair touch-none rounded-control ring-1 ring-inset ring-primary outline-none focus-visible:ring-2 focus-visible:ring-focus-ring forced-colors:forced-color-adjust-none"
        style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)`, backgroundImage: 'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)' }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary shadow-sm ring-1 ring-overlay-scrim"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, backgroundColor: rgbHex }}
        />
      </div>
      <div className="flex items-center gap-2">
        {EyeDropper ? (
          <button
            type="button"
            aria-label="Pick colour from screen"
            title="Pick colour from screen"
            onClick={() => { void pickFromScreen(); }}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control text-tertiary transition-colors hover:bg-tertiary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
              <path d="m2 22 1-1h3l9-9" />
              <path d="M3 21v-3l9-9" />
              <path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z" />
            </svg>
          </button>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <ColorSlider channel="hue" label="Hue" value={hsv.h} onValueChange={(h) => emit({ ...hsv, h }, alpha)} />
          {allowAlpha ? (
            <ColorSlider channel="alpha" label="Opacity" color={rgbHex} value={alpha} onValueChange={(a) => emit(hsv, a)} />
          ) : null}
        </div>
      </div>
      <Field labelPlacement="inline">
        <Field.Label>Hex</Field.Label>
        <TextField
          key={hexRevision}
          size="sm"
          value={allowAlpha && alpha < 1 ? rgbHex + Math.round(alpha * 255).toString(16).padStart(2, '0') : rgbHex}
          onValueChange={(draft) => {
            const next = normalizeHex(draft, allowAlpha);
            if (!next) { setHexRevision((n) => n + 1); return; }
            emit(hexToHsv(next), allowAlpha && next.length === 9 ? parseInt(next.slice(7), 16) / 255 : next.length === 7 ? alpha : 1);
          }}
          commitOn="blur"
          maxLength={allowAlpha ? 9 : 7}
          selectOnFocus
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
    </div>
  );
}
