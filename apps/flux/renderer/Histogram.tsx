import { useCallback, useEffect, useRef, useState } from "react";
import { Toggle } from "@lumacast/ui";
import type { Recipe, Photo } from "@lumacast/photo-model";
import type { HistogramData, PixelReadout } from "./histogram-data";
const zones = [
  ["blacks", "Blacks", -100, 100, 1],
  ["shadows", "Shadows", -100, 100, 1],
  ["exposure", "Exposure", -5, 5, 0.05],
  ["highlights", "Highlights", -100, 100, 1],
  ["whites", "Whites", -100, 100, 1],
] as const;
// Channel masks are data, so they keep their literal RGB: the triangle is
// reporting which channel is clipping. The no-mask fallback is chrome, not
// data, and takes the shared theme's muted ink instead of a fixed neutral.
function color(mask: number) {
  return mask
    ? `rgb(${mask & 1 ? 210 : 0},${mask & 2 ? 210 : 0},${mask & 4 ? 210 : 0})`
    : "var(--text-color-tertiary)";
}
export function Histogram({
  data,
  sample,
  photo,
  recipe,
  busy,
  onDraft,
  onCommit,
  clipping,
  onClipping,
  onHover,
}: {
  data: HistogramData | null;
  sample: PixelReadout;
  photo?: Photo;
  recipe?: Recipe;
  busy: boolean;
  onDraft: (r: Recipe | null, photoId?: string, revision?: number) => void;
  onCommit: (
    patch: Partial<Recipe>,
    revision?: number,
    photoId?: string,
  ) => void;
  clipping: { shadows: boolean; highlights: boolean };
  onClipping: (kind: "shadows" | "highlights") => void;
  onHover: (kind: "shadows" | "highlights" | null) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const drag = useRef<{
    x: number;
    width: number;
    index: number;
    pointerId: number;
    photoId: string;
    recipe: Recipe;
    revision: number;
    value: number;
  } | null>(null);
  const cancelDrag = useCallback(() => {
    const activeDrag = drag.current;
    if (!activeDrag) return;
    drag.current = null;
    onDraft(null, activeDrag.photoId, activeDrag.revision);
  }, [onDraft]);
  useEffect(() => {
    const activeDrag = drag.current;
    if (activeDrag && (busy || activeDrag.photoId !== photo?.id
      || activeDrag.revision !== photo?.revision)) cancelDrag();
  }, [busy, photo?.id, photo?.revision, cancelDrag]);
  const peak = Math.max(1, ...(data?.channels.flat() ?? []));
  const path = (bins: number[]) =>
    `M0 80 ${bins.map((n, i) => `L${i} ${80 - (78 * n) / peak}`).join(" ")} L255 80 Z`;
  const active = hover === null ? null : zones[hover];
  return (
    <section
      className="flex-none border-b border-primary px-2 pb-1 pt-1.5"
      aria-label="Histogram"
      title="RGB distribution of the rendered sRGB preview. Left: shadows. Right: highlights."
    >
      <div className="flex h-5 items-center justify-between text-tertiary text-annotation">
        <span
          className="flex"
          style={{ color: color(data?.shadowChannels ?? 0) }}
          onMouseEnter={() => onHover("shadows")}
          onMouseLeave={() => onHover(null)}
          onBlur={() => onHover(null)}
        >
          <Toggle
            size="sm"
            className="text-[inherit] hover:text-[inherit] data-[pressed]:text-[inherit]"
            aria-label="Shadow clipping"
            pressed={clipping.shadows}
            onPressedChange={() => onClipping("shadows")}
            title={`${data?.shadows ?? 0} sampled pixels have a channel at 0. Hover to preview; click to keep on.`}
          >
            ▲
          </Toggle>
        </span>
        <span>Histogram</span>
        <span
          className="flex"
          style={{ color: color(data?.highlightChannels ?? 0) }}
          onMouseEnter={() => onHover("highlights")}
          onMouseLeave={() => onHover(null)}
          onBlur={() => onHover(null)}
        >
          <Toggle
            size="sm"
            className="text-[inherit] hover:text-[inherit] data-[pressed]:text-[inherit]"
            aria-label="Highlight clipping"
            pressed={clipping.highlights}
            onPressedChange={() => onClipping("highlights")}
            title={`${data?.highlights ?? 0} sampled pixels have a channel at 255. Hover to preview; click to keep on.`}
          >
            ▲
          </Toggle>
        </span>
      </div>
      <div
        className="histogram-plot"
        onPointerLeave={() => {
          if (!drag.current) setHover(null);
        }}
      >
        <svg
          viewBox="0 0 255 80"
          preserveAspectRatio="none"
          role="img"
          aria-label="Red, green, and blue tonal distribution"
        >
          {/* Grid is chart chrome and follows the shared border token. */}
          {[51, 102, 153, 204].map((x) => (
            <line
              key={x}
              className="histogram-grid"
              x1={x}
              x2={x}
              y1="0"
              y2="80"
              strokeWidth=".5"
            />
          ))}
          {/* RGB channel fills retain their data-specific colours. */}
          {data?.channels.map((bins, i) => (
            <path
              key={i}
              data-channel={["red", "green", "blue"][i]}
              d={path(bins)}
              fill={["#d04040", "#40c050", "#4075d8"][i]}
              style={{ mixBlendMode: "screen" }}
              fillOpacity=".72"
            />
          ))}
        </svg>
        {!data && (
          <span className="pointer-events-none absolute inset-0 grid place-items-center text-tertiary text-annotation">
            {photo?.missing
              ? "Original missing"
              : photo
                ? "Waiting for preview…"
                : "No photo"}
          </span>
        )}
        {zones.map(([key, label, min, max, step], index) => (
          <button
            key={key}
            role="slider"
            aria-label={`Histogram ${label}`}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={recipe?.[key] ?? 0}
            disabled={!photo || !recipe || !data}
            aria-disabled={busy || undefined}
            className={`histogram-zone ${hover === index ? "hovered" : ""}`}
            style={{ left: `${index * 20}%` }}
            title={`Drag to adjust ${label}; double-click to reset`}
            onPointerEnter={() => setHover(index)}
            onFocus={() => setHover(index)}
            onBlur={() => {
              if (!drag.current) setHover(null);
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary || !photo || !recipe || busy || !data) return;
              if (drag.current && drag.current.pointerId !== e.pointerId) return;
              e.preventDefault();
              e.currentTarget.focus();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                x: e.clientX,
                width: e.currentTarget.parentElement!.clientWidth,
                index,
                pointerId: e.pointerId,
                photoId: photo.id,
                recipe: { ...recipe },
                revision: photo.revision,
                value: recipe[key],
              };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.index !== index || d.pointerId !== e.pointerId) return;
              if (!photo || d.photoId !== photo.id || busy) return;
              const value = Math.max(
                min,
                Math.min(
                  max,
                  Math.round(
                    (d.recipe[key] +
                      ((e.clientX - d.x) / d.width) * (max - min)) /
                      step,
                  ) * step,
                ),
              );
              d.value = Number(value.toFixed(2));
              onDraft({ ...d.recipe, [key]: d.value }, d.photoId, d.revision);
            }}
            onPointerUp={(event) => {
              const d = drag.current;
              if (!d || d.index !== index || d.pointerId !== event.pointerId) return;
              drag.current = null;
              if (!photo || d.photoId !== photo.id || busy) {
                onDraft(null, d.photoId, d.revision);
                return;
              }
              if (d.value !== d.recipe[key])
                onCommit({ [key]: d.value }, d.revision, d.photoId);
              else onDraft(null, d.photoId, d.revision);
            }}
            onPointerCancel={(event) => {
              if (drag.current?.pointerId === event.pointerId) cancelDrag();
            }}
            onLostPointerCapture={(event) => {
              if (drag.current?.pointerId === event.pointerId) cancelDrag();
            }}
            onDoubleClick={() => {
              if (photo && recipe && !busy && data)
                onCommit({ [key]: 0 }, photo.revision, photo.id);
            }}
            onKeyDown={(e) => {
              if (!recipe || !photo || !data) return;
              const direction = ["ArrowRight", "ArrowUp"].includes(e.key)
                ? 1
                : ["ArrowLeft", "ArrowDown"].includes(e.key)
                  ? -1
                  : 0;
              if (direction) {
                e.preventDefault();
                if (busy) return;
                onCommit(
                  {
                    [key]: Number(
                      Math.max(
                        min,
                        Math.min(
                          max,
                          recipe[key] + direction * step * (e.shiftKey ? 10 : 1),
                        ),
                      ).toFixed(2),
                    ),
                  },
                  photo?.revision,
                  photo?.id,
                );
              }
            }}
          />
        ))}
      </div>
      <div className="flex h-[22px] items-center justify-between text-tertiary tabular-nums text-annotation" aria-live="off">
        {active ? (
          <>
            <span>{active[1]}</span>
            <span>
              {(recipe?.[active[0]] ?? 0).toFixed(
                active[0] === "exposure" ? 2 : 0,
              )}
            </span>
          </>
        ) : sample ? (
          <span className="flex gap-2">
            {["R", "G", "B"].map((c, i) => (
              <span key={c}>
                {c} {((sample[i] / 255) * 100).toFixed(1)}%
              </span>
            ))}
          </span>
        ) : (
          <>
            <span>Shadows</span>
            <span>Highlights</span>
          </>
        )}
      </div>
    </section>
  );
}
