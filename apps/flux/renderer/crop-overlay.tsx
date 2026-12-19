import type { CropBox } from "./crop";

/** The crop rectangle with its eight handles; handles are keyboard-resizable (Shift for larger steps). */
export function CropOverlay({
  crop,
  onResize,
}: {
  crop: CropBox;
  /** A keyboard resize of one handle by a fraction of the image. */
  onResize: (handle: string, dx: number, dy: number) => void;
}) {
  return (
    <div
      className="crop-rectangle"
      data-handle="move"
      style={{
        left: `${crop.x * 100}%`,
        top: `${crop.y * 100}%`,
        width: `${crop.width * 100}%`,
        height: `${crop.height * 100}%`,
      }}
    >
      <i />
      <i />
      {["n", "ne", "e", "se", "s", "sw", "w", "nw"].map((h) => (
        <button
          key={h}
          data-handle={h}
          className={`crop-handle handle-${h}`}
          aria-label={`Resize crop ${h}`}
          onKeyDown={(e) => {
            const delta = e.shiftKey ? 0.02 : 0.005;
            const dx = e.key === "ArrowLeft" ? -delta : e.key === "ArrowRight" ? delta : 0;
            const dy = e.key === "ArrowUp" ? -delta : e.key === "ArrowDown" ? delta : 0;
            if (dx || dy) {
              e.preventDefault();
              onResize(h, dx, dy);
            }
          }}
        />
      ))}
    </div>
  );
}
