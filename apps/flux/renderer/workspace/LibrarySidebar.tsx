import { ArrowDownToLine, FolderOpen, Heart, Images, Plus } from "lucide-react";
import { ListRow, ReacstButton, Sidebar } from "@lumacast/ui";
import { FolderBrowser } from "../FolderBrowser";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";

const SECTIONS = [
  ["all", Images, "All photos"],
  ["favorites", Heart, "Favorites"],
  ["jobs", ArrowDownToLine, "Exports"],
] as const;

export function LibrarySidebar() {
  const ui = useUiStore();
  const { library, actions, safe, busy } = useApp();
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
          <p className="muted small px-2">Imported folders appear here.</p>
        )}
      </Sidebar.Group>
      <FolderBrowser onImport={actions.importPaths} onError={(notice) => ui.set({ notice })} />
      <Sidebar.Footer className="flex flex-col gap-1">
        <ReacstButton size="sm" fullWidth disabled={busy} onClick={() => safe(() => actions.requestImport())}>
          <Plus size={13} />
          Import photos
        </ReacstButton>
        <ReacstButton size="sm" fullWidth variant="ghost" disabled={busy} onClick={() => safe(() => actions.requestImport(true))}>
          <FolderOpen size={13} />
          Import folder
        </ReacstButton>
      </Sidebar.Footer>
    </Sidebar>
  );
}
