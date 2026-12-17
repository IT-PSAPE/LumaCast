import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TrimBar } from "../../../../apps/soundboard/renderer/trim-bar";

const rect = { x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24, toJSON: () => ({}) };
// The handles travel the bar minus 8px at each end: 184px wide, starting 8px in.
const clientXAt = (value: number) => 8 + (value / 100) * 184;
const pointer = (x: number, extra = {}) => ({ button: 0, buttons: 1, pointerId: 1, isPrimary: true, clientX: x, ...extra });

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value() {} });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value() {} });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { configurable: true, value() { return false; } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Harness({ onSeek, onChange, onCommit, disabled, position = 50 }: { onSeek: (v: number) => void; onChange?: (v: [number, number]) => void; onCommit?: (v: [number, number]) => void; disabled?: boolean; position?: number | null }) {
  const [value, setValue] = useState<[number, number]>([20, 60]);
  return <TrimBar min={0} max={100} step={1} value={value} disabled={disabled} position={position} startLabel="Start" endLabel="End" onSeek={onSeek}
    onValueChange={(next) => { setValue(next); onChange?.(next); }} onCommit={onCommit} />;
}

const track = () => screen.getByRole("slider", { name: "Start" }).parentElement!.parentElement!;
const fill = () => track().querySelector<HTMLElement>("[data-range-drag]")!;

describe("TrimBar", () => {
  it("scrubs from a press on the track outside the filled region without moving a handle", () => {
    const onSeek = vi.fn(); const onChange = vi.fn(); const onCommit = vi.fn();
    render(<Harness onSeek={onSeek} onChange={onChange} onCommit={onCommit} />);
    fireEvent.pointerDown(track(), pointer(clientXAt(75)));
    expect(onSeek).toHaveBeenLastCalledWith(75);
    fireEvent.pointerMove(track(), pointer(1000));
    expect(onSeek).toHaveBeenLastCalledWith(100);
    fireEvent.pointerUp(track(), pointer(1000, { buttons: 0 }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("seeks on a click inside the filled region and not on a drag that moves the range", () => {
    const onSeek = vi.fn(); const onChange = vi.fn();
    render(<Harness onSeek={onSeek} onChange={onChange} />);
    fireEvent.pointerDown(fill(), pointer(clientXAt(40)));
    fireEvent.pointerUp(fill(), pointer(clientXAt(40), { buttons: 0 }));
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(40);

    onSeek.mockClear();
    fireEvent.pointerDown(fill(), pointer(80));
    fireEvent.pointerMove(fill(), pointer(100));
    fireEvent.pointerUp(fill(), pointer(100, { buttons: 0 }));
    expect(onChange).toHaveBeenCalled();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("does not seek after a canceled press", () => {
    const onSeek = vi.fn();
    render(<Harness onSeek={onSeek} />);
    fireEvent.pointerDown(fill(), pointer(80));
    fireEvent.pointerCancel(fill(), pointer(80));
    fireEvent.pointerUp(fill(), pointer(80, { buttons: 0 }));
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("ignores presses while disabled and hides the playhead", () => {
    const onSeek = vi.fn();
    const { container } = render(<Harness onSeek={onSeek} disabled />);
    fireEvent.pointerDown(track(), pointer(150));
    expect(onSeek).not.toHaveBeenCalled();
    expect(container.querySelector("[data-trim-playhead]")).toBeNull();
  });

  it("places the playhead at its position on the same 8px-inset travel as the handles, and omits it when there is none", () => {
    const view = render(<Harness onSeek={() => undefined} position={25} />);
    const playhead = view.container.querySelector<HTMLElement>("[data-trim-playhead]")!;
    expect(playhead).toHaveStyle({ left: "25%" });
    expect(playhead.parentElement).toHaveStyle({ insetInline: "8px" });
    expect(fill().parentElement).toHaveStyle({ insetInline: "8px" });
    view.rerender(<Harness onSeek={() => undefined} position={null} />);
    expect(view.container.querySelector("[data-trim-playhead]")).toBeNull();
  });
});
