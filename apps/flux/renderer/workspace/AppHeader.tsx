import { Robot, DownloadSimple, SquaresFour, Image as ImageIcon, SlidersHorizontal } from '@phosphor-icons/react';
import { ApplicationMenuButton, Button, SegmentedControl, WindowChrome } from "@lumacast/ui";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";

/** Custom title bar: view switch, agent dialog and export. */
export function AppHeader() {
  const ui = useUiStore();
  const { library } = useApp();
  const view = useUi((s) => s.view);
  const selectionCount = useUi((s) => s.selection.length);
  return (
    <WindowChrome>
      <WindowChrome.Start draggable>
        <ApplicationMenuButton onOpen={(x, y) => window.lumaflux.showApplicationMenu(x, y)} />
        <SlidersHorizontal size={16} className="text-brand" />
        <WindowChrome.Title>Lumaflux</WindowChrome.Title>
      </WindowChrome.Start>
      <WindowChrome.Center>
        <div className="[-webkit-app-region:no-drag]">
          <SegmentedControl
            label="View"
            value={view}
            onValueChange={(next) => {
              if (next === "gallery") ui.set({ view: "gallery" });
              else if (next === "editor") {
                ui.set({ view: "editor" });
                if (ui.get().section === "jobs") ui.set({ section: "all" });
              }
            }}
          >
            <SegmentedControl.Label value="gallery" className="gap-1.5">
              <SquaresFour size={13} />
              Library
            </SegmentedControl.Label>
            <SegmentedControl.Label value="editor" className="gap-1.5" disabled={!library.photo}>
              <ImageIcon size={13} />
              Edit
            </SegmentedControl.Label>
          </SegmentedControl>
        </div>
      </WindowChrome.Center>
      <WindowChrome.End>
        <Button size="md" onClick={() => ui.set({ agentOpen: true })}>
          <Robot size={13} />
          Agents
        </Button>
        <Button
          size="md"
          variant="primary"
          disabled={!selectionCount}
          onClick={() => ui.set({ exportIds: [...ui.get().selection] })}
        >
          <DownloadSimple size={13} />
          Export
          {selectionCount > 0 ? ` (${selectionCount})` : ""}
        </Button>
      </WindowChrome.End>
    </WindowChrome>
  );
}
