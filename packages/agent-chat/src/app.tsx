// What the assistant needs to know about the app it is in. Everything else in
// this package is the same in every app.
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { AgentBridge, AgentMcpStatus, AgentRules, AgentToolRisk } from '@lumacast/agent-model';
import type { ToolCallPart, ToolCallSummary } from './chat/sentence';
import type { SettingsPart } from './settings/settings-part';

export type Glyph = ComponentType<{ className?: string }>;

/** Turns a tool call into words, with the names of the things now in the app. */
export interface AgentWords {
  summarize(part: ToolCallPart): ToolCallSummary;
  /** What a request asks, what a pointer held over it adds, and a line above it that must be seen before a yes. */
  approval(toolId: string, params: unknown): { question: string; detail?: string; row?: { label: string; after: string } };
}

export interface AgentPermissionArea {
  id: string;
  label: string;
  tools: readonly { id: string; title: string; description: string }[];
}

export interface AgentApp {
  name: string;
  /** Where this window keeps which chat to return to. */
  storageKey: string;
  bridge: AgentBridge;
  rules: AgentRules;
  /** `null` for a tool the app no longer has. */
  riskOf(toolId: string): AgentToolRisk | null;
  permissionAreas: readonly AgentPermissionArea[];
  /** Icons for the things sentences name, by kind. */
  objectIcons: Readonly<Record<string, Glyph>>;
  useWords(): AgentWords;
  /** Things to ask in an empty chat. */
  useSuggestions(): readonly string[];
  /** Goes to the assistant's settings, at `part` if the app gives each a page. */
  useOpenSettings(): (part?: SettingsPart) => void;
  /** What is open in the app and can go with a message, by the app's own ids. */
  useAttachable?(): readonly { label: string; items: readonly string[] }[];
  copy: {
    welcomeTitle: string;
    welcome: string;
    /** For an app that shows the model pictures: that they leave this computer. */
    pictures?: string;
    /** Under "Drop to attach". */
    attachable: string;
    /** Ends a failed reply that changed nothing. */
    nothingChanged: string;
    instructions: string;
    instructionsPlaceholder: string;
    folders: string;
    /** What the assistant may do in an allowed folder. */
    folderUse: string;
  };
  outsideApps: {
    description: string;
    /** What a person pastes into another app, as Settings shows it. */
    instruction(status: AgentMcpStatus): string;
    command(status: AgentMcpStatus): string;
    /** For an app whose clients share a key. */
    resetKey?(): Promise<AgentMcpStatus>;
  };
}

const AgentAppContext = createContext<AgentApp | null>(null);

/** `app` must keep its identity: it describes the app, not its state. */
export function AgentAppProvider({ app, children }: { app: AgentApp; children: ReactNode }) {
  return <AgentAppContext.Provider value={app}>{children}</AgentAppContext.Provider>;
}

export function useAgentApp(): AgentApp {
  const app = useContext(AgentAppContext);
  if (!app) throw new Error('useAgentApp must be used within AgentAppProvider');
  return app;
}

/** "this Mac" where that is true, "this computer" elsewhere. */
export function useThisComputer(): string {
  return useAgentApp().bridge.platform === 'darwin' ? 'this Mac' : 'this computer';
}
