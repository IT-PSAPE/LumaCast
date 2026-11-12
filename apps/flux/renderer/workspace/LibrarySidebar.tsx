import { ArrowDownToLine, FolderOpen, Heart, History, Images, Plus } from "lucide-react";
import { ListRow, Button, Sidebar } from "@lumacast/ui";
import { FolderBrowser } from "../FolderBrowser";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";
import { notify } from "./work";

const SECTIONS = [
  ["all", Images, "All photos"],
  ["favorites", Heart, "Favorites"],
  ["jobs", ArrowDownToLine, "Exports"],
] as const;

export function LibrarySidebar() {
  const ui = useUiStore();
  const { library, actions, safe, busy, removed } = useApp();
  const section = useUi((s) => s.section);
  const leftWidth = useUi((s) => s.leftWidth);
  const choose = (next: string) => ui.set({ section: next, view: "gallery" });
  return (
    <Sidebar resizable width={leftWidth} onWidthChange={(width) => ui.set({ leftWidth: width })} min={180} max={480}>
      <Sidebar.Group label="Library">
        <Sidebar.Nav aria-label="Library">
          {SECTIONS.map(([id, Icon, label]) => (
            <ListRow key={id} as="button" density="compact" selected={section === id} onClick={() => choose(id)}>
              <ListRow.Leading>
                <Icon size={13} />
              </ListRow.Leading>
              <ListRow.Label>{label}</ListRow.Label>
            </ListRow>
          ))}
          <ListRow as="button" density="compact" onClick={() => ui.set({ removedOpen: true })}>
            <ListRow.Leading>
              <History size={13} />
            </ListRow.Leading>
            <ListRow.Label>Recently removed{removed.length ? ` (${removed.length})` : ""}</ListRow.Label>
          </ListRow>
        </Sidebar.Nav>
      </Sidebar.Group>
      <Sidebar.Group label="Folders">
        {library.folders.length ? (
          library.folders.map((folder) => (
            <ListRow key={folder} as="button" density="compact" selected={section === folder} onClick={() => choose(folder)}>
              <ListRow.Leading>
                <FolderOpen size={13} />
              </ListRow.Leading>
              <ListRow.Label>
                <span title={folder}>{folder.split(/[\\/]/).pop()}</span>
              </ListRow.Label>
            </ListRow>
          ))
        ) : (
          <p className="px-2 text-tertiary label-xs">Imported folders appear here.</p>
        )}
      </Sidebar.Group>
      <FolderBrowser onImport={actions.importPaths} onError={(message) => notify(ui, message, "error")} />
      <Sidebar.Footer className="flex flex-col gap-1">
        <Button size="sm" fullWidth disabled={busy} onClick={() => safe(() => actions.requestImport())}>
          <Plus size={13} />
          Import photos
        </Button>
        <Button size="sm" fullWidth variant="ghost" disabled={busy} onClick={() => safe(() => actions.requestImport(true))}>
          <FolderOpen size={13} />
          Import folder
        </Button>
      </Sidebar.Footer>
    </Sidebar>
  );
}
