import { createContext, useContext } from "react";
import type { AppState } from "@lumacast/photo-model";
import type { DesktopAPI } from "../../shared/desktop-api";
import type { PhotoCommand } from "../../shared/photo-command";
import type { Safe } from "./work";
import type { LibraryView } from "./use-library-view";
import type { useSelection } from "./use-selection";
import type { EditorActions } from "./use-editor-actions";
import type { LibraryActions } from "./use-library-actions";

export interface AppContextValue {
  api: DesktopAPI;
  state: AppState;
  run: PhotoCommand;
  refresh: () => Promise<AppState>;
  safe: Safe;
  busy: boolean;
  library: LibraryView;
  selection: ReturnType<typeof useSelection>;
  editor: EditorActions;
  actions: LibraryActions;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("AppContext is missing");
  return value;
}
