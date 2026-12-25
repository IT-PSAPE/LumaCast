// What is LumaCast's own in the assistant: its actions, its words for them, and
// its copy.
import {
  FrameCorners, Image, Lightning, ListBullets, MonitorPlay, MusicNoteSimple, PaintBrush, Presentation, SquaresFour, Tag, Timer,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { AgentAppProvider, AgentChatProvider as SharedAgentChatProvider, type AgentApp, type AgentWords, type Glyph } from '@lumacast/agent-chat';
import { ACTION_AREAS, ACTION_METADATA, agentActionsInArea, type ActionId, type ActionMetadata } from '@lumacast/commands';
import { agentRules, type ObjectKind } from '@lumacast/protocol';
import { Minus } from '@lumacast/ui';
import { useCast } from '@renderer/contexts/app-context';
import { useSlideData } from '@renderer/contexts/slide-context';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { castApi } from '@renderer/runtime/cast-gateway';
import { approvalQuestion, summarizeToolCall } from './tool-call-summary';

const OBJECT_ICONS: Record<ObjectKind, Glyph> = {
  lyric: MusicNoteSimple, presentation: Presentation, slide: FrameCorners, playlist: ListBullets, separator: Minus,
  media: Image, overlay: SquaresFour, theme: PaintBrush, stage: MonitorPlay, automation: Lightning, timer: Timer, tag: Tag,
};

/** Turns the ids in a step into the names of real things. */
function useWords(): AgentWords {
  const { snapshot } = useCast();
  const { currentSlide } = useSlideData();
  const names = { snapshot, selectedSlideId: currentSlide?.id ?? null };
  return {
    summarize: (part) => summarizeToolCall(part, names),
    approval(actionId, params) {
      const path = (params as { path?: unknown } | null)?.path;
      return { question: approvalQuestion(actionId as ActionId, params, names), ...(typeof path === 'string' ? { detail: path } : {}) };
    },
  };
}

function useSuggestions(): string[] {
  const { snapshot } = useCast();
  const item = snapshot?.lyrics[0] ?? snapshot?.presentations[0];
  return [
    ...(item ? [`Fix typos in ${item.title}`] : []),
    'Build Sunday’s playlist from a file',
    'What is live right now?',
  ];
}

function useOpenSettings(): () => void {
  const { actions: workbench } = useWorkbench();
  return () => {
    workbench.setSettingsTab('assistant');
    workbench.setWorkbenchMode('settings');
  };
}

export const castAgentApp: AgentApp = {
  name: 'LumaCast',
  storageKey: 'lumacast.agent-chat.v1',
  bridge: castApi,
  rules: agentRules,
  riskOf: (actionId) => (ACTION_METADATA[actionId as ActionId] as ActionMetadata | undefined)?.risk ?? null,
  permissionAreas: ACTION_AREAS.map((area) => ({
    ...area,
    tools: agentActionsInArea(area.id).map((id) => ({ id, title: ACTION_METADATA[id].title, description: ACTION_METADATA[id].description })),
  })),
  objectIcons: OBJECT_ICONS,
  useWords,
  useSuggestions,
  useOpenSettings,
  copy: {
    welcomeTitle: 'Ask about your show',
    welcome: 'It can find, change and run things in LumaCast. It asks before anything goes live or is deleted.',
    pictures: 'Slides and media the assistant looks at are sent to the provider you choose.',
    attachable: 'PDF, Word, text, Markdown, CSV or JSON',
    nothingChanged: 'Nothing in your show changed.',
    instructions: 'What the assistant should always know about your services.',
    instructionsPlaceholder: 'For example: We use the NIV. Keep song titles in title case.',
    // The assistant only ever reads from these folders (`PathAuthorizer` in main), so the page says "open", never "save".
    folders: 'Where the assistant can open files.',
    folderUse: 'Open only',
  },
  outsideApps: {
    description: 'Let AI apps like Claude Code or Codex control LumaCast. They follow your rules under Permissions and ask you in their own window when an action needs your OK.',
    instruction: ({ endpoint }) => `Add LumaCast as an MCP server. It runs at ${endpoint} and every request needs the header Authorization: Bearer ….`,
    command: ({ endpoint }) => `claude mcp add --transport http lumacast ${endpoint} --header "Authorization: Bearer …"`,
    resetKey: () => castApi.agentResetMcpKey(),
  },
};

export function AgentChatProvider({ children }: { children: ReactNode }) {
  return <AgentAppProvider app={castAgentApp}><SharedAgentChatProvider>{children}</SharedAgentChatProvider></AgentAppProvider>;
}
