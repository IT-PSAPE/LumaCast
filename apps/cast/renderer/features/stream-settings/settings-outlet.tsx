import { create } from 'zustand';

interface OutletState {
  element: HTMLElement | null;
  setElement: (element: HTMLElement | null) => void;
}

const useOutletStore = create<OutletState>()((set) => ({
  element: null,
  setElement: (element) => set({ element }),
}));

/**
 * Where the Stream settings page appears. The Stream host (a sibling of the screens, mounted for as long as the stream
 * runtime runs) portals the page into this element, so the page keeps the studio's providers while the Settings
 * screen stays ordinary LumaCast code.
 */
export function StreamSettingsOutlet() {
  const setElement = useOutletStore((state) => state.setElement);
  return <div ref={setElement} data-stream-settings-outlet="" className="flex flex-col gap-6" />;
}

/** The mounted outlet, or `null` while the Settings screen does not show a Stream page. */
export function useStreamSettingsOutlet(): HTMLElement | null {
  return useOutletStore((state) => state.element);
}
