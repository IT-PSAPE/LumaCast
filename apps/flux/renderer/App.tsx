import { useState } from "react";
import { Banner, EmptyState, ReacstButton, Spinner, StatusBar } from "@lumacast/ui";
import type { DesktopAPI } from "../shared/desktop-api";
import { AgentDialog, ExportDialog } from "./Dialogs";
import { AppHeader } from "./workspace/AppHeader";
import { EditorInspector, EditorWorkspace } from "./workspace/EditorWorkspace";
import { ExportsView } from "./workspace/ExportsView";
import { Gallery } from "./workspace/Gallery";
import { LibrarySidebar } from "./workspace/LibrarySidebar";
import { LibraryToolbar } from "./workspace/LibraryToolbar";
import { AppContext, type AppContextValue } from "./workspace/app-context";
import { useAppCommands } from "./workspace/use-app-commands";
import { useEditorActions } from "./workspace/use-editor-actions";
import { useLibraryActions } from "./workspace/use-library-actions";
import { useLibraryView } from "./workspace/use-library-view";
import { useSelection } from "./workspace/use-selection";
import { createSafe } from "./workspace/work";
import { usePhotoCatalog } from "./hooks/use-photo-catalog";
import { primaryShortcutLabel } from "./shortcuts";
import { createUiStore, UiStoreContext, useUi, useUiStore } from "./store/ui-store";

declare global {
  interface Window {
    lumaflux: DesktopAPI;
  }
}
const api = window.lumaflux;

export function App() {
  const [ui] = useState(() => createUiStore());
  return (
    <UiStoreContext.Provider value={ui}>
      <Shell />
    </UiStoreContext.Provider>
  );
}

function Shell() {
  const ui = useUiStore();
  const { state, status, error, refresh, run, getSnapshot } = usePhotoCatalog(api);
  const safe = createSafe(ui);
  const view = useUi((s) => s.view);
  const section = useUi((s) => s.section);
  const notice = useUi((s) => s.notice);
  const exportIds = useUi((s) => s.exportIds);
  const agentOpen = useUi((s) => s.agentOpen);
  const busy = useUi((s) => s.pendingWork) > 0;

  const library = useLibraryView(state);
  const selection = useSelection({
    api,
    ui,
    safe,
    catalogSelection: state.selection,
    visibleIds: library.visibleIds,
    selectableIds: library.selectableIds,
    refresh,
    getSnapshot,
  });
  const names = new Map(state.photos.map((p) => [p.id, p.name]));
  const actions = useLibraryActions({ api, ui, safe, run, library, selection, names });
  const editor = useEditorActions({ api, ui, run, refresh, library, selection });
  useAppCommands({ api, ui, safe, busy, library, selection, editor, libraryActions: actions });

  const context: AppContextValue = { api, state, run, refresh, safe, busy, library, selection, editor, actions };
  const retry = (
    <ReacstButton aria-label="Retry library" onClick={() => void refresh().catch(() => {})}>
      Retry
    </ReacstButton>
  );
  const showEditor = view === "editor" && library.photo && library.recipe;

  return (
    <AppContext.Provider value={context}>
      <div
        className="app"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          e.preventDefault();
          void safe(() => actions.importPaths(api.pathsForFiles(Array.from(e.dataTransfer.files))));
        }}
      >
        <AppHeader />
        <div className="workspace">
          {view === "gallery" && <LibrarySidebar />}
          <main className="main-area">
            {status === "ready" && error ? (
              <div className="shrink-0 p-2">
                <Banner tone="error" action={<ReacstButton variant="ghost" aria-label="Retry library" onClick={() => void refresh().catch(() => {})}>Retry</ReacstButton>}>
                  {error}
                </Banner>
              </div>
            ) : null}
            {status === "loading" ? (
              <EmptyState.Root role="status">
                <EmptyState.Icon><Spinner /></EmptyState.Icon>
                <EmptyState.Title>Loading library…</EmptyState.Title>
              </EmptyState.Root>
            ) : status === "error" ? (
              <EmptyState.Root role="alert">
                <EmptyState.Title>Could not open the library</EmptyState.Title>
                <EmptyState.Description>{error}</EmptyState.Description>
                <EmptyState.Action>{retry}</EmptyState.Action>
              </EmptyState.Root>
            ) : section === "jobs" ? (
              <ExportsView />
            ) : (
              <>
                {view === "gallery" && <LibraryToolbar />}
                {showEditor ? <EditorWorkspace /> : <Gallery />}
              </>
            )}
          </main>
          {view === "editor" && <EditorInspector />}
        </div>
        <StatusBar label="Flux status">
          <StatusBar.Start>
            <StatusBar.Item busy={busy} live>
              {busy ? "Working…" : status === "ready" ? "Ready" : status === "error" ? "Library unavailable" : "Opening library…"}
            </StatusBar.Item>
          </StatusBar.Start>
          <StatusBar.End>
            <StatusBar.Item>
              {state.activity[0]?.source === "MCP"
                ? `Agent: ${state.activity[0].action}`
                : `G Library · E Edit · ← → Navigate · 0–5 Rate · F Favorite · ${primaryShortcutLabel(api.platform, "Z")} Undo`}
            </StatusBar.Item>
          </StatusBar.End>
        </StatusBar>
        {notice && (
          <div className="pointer-events-none fixed bottom-10 left-[230px] z-20 w-[min(650px,60vw)] [&_button]:pointer-events-auto">
            <Banner onDismiss={() => ui.set({ notice: "" })}>
              <p className="max-h-44 overflow-auto whitespace-pre-wrap">{notice}</p>
            </Banner>
          </div>
        )}
        <ExportDialog
          open={exportIds !== null}
          onClose={() => ui.set({ exportIds: null })}
          count={exportIds?.length ?? 0}
          api={api}
          onExport={async (options) => {
            await run("export_photos", { ...options, ids: exportIds ?? [] });
            ui.set({ section: "jobs", view: "gallery" });
          }}
        />
        <AgentDialog open={agentOpen} onClose={() => ui.set({ agentOpen: false })} api={api} />
      </div>
    </AppContext.Provider>
  );
}
