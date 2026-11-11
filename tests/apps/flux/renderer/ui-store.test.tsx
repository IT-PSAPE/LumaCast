import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { createUiStore, UiStoreContext, useUi } from "../../../../apps/flux/renderer/store/ui-store";

describe("flux UI store", () => {
  it("notifies subscribers only for real changes", () => {
    const store = createUiStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ view: "gallery" });
    expect(listener).not.toHaveBeenCalled();
    store.set({ view: "editor" });
    store.set((s) => ({ pendingWork: s.pendingWork + 1 }));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get().pendingWork).toBe(1);
  });

  it("re-renders a component only when its selected slice changes", () => {
    const store = createUiStore();
    let renders = 0;
    function Probe() {
      renders++;
      return <span>{useUi((s) => s.query)}</span>;
    }
    render(<UiStoreContext.Provider value={store}><Probe /></UiStoreContext.Provider>);
    const before = renders;
    act(() => store.set({ sort: "date" }));
    expect(renders).toBe(before);
    act(() => store.set({ query: "abc" }));
    expect(screen.getByText("abc")).toBeInTheDocument();
  });

  it("persists panel widths", () => {
    const store = createUiStore();
    store.set({ leftWidth: 300 });
    expect(localStorage.getItem("leftPanelWidth")).toBe("300");
  });
});
