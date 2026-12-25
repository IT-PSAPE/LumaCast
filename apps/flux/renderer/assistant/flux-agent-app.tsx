// What is LumaFlux's own in the assistant: its tools, its words for them, and
// its copy.
import type { AgentApp, AgentWords } from '@lumacast/agent-chat';
import { Image, Images } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { agentRules, approvalQuestion, connectInstruction, PERMISSION_AREAS, riskOf } from '../../shared/assistant-tools';
import { plural } from '../../shared/text';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { activePhoto, targets } from '../state/view';
import { summarizeToolCall } from './words';

function useWords(): AgentWords {
  const photos = useFlux((state) => state.photos), shoots = useFlux((state) => state.shoots);
  return useMemo(() => {
    const library = { shoots, photos: [...photos.values()] };
    return {
      summarize: (part) => summarizeToolCall(part, library),
      approval: (tool, params) => approvalQuestion(tool, params, library),
    };
  }, [photos, shoots]);
}

const SUGGESTIONS = ['Pick the best photos in this shoot', 'Brighten the dark photos', 'Which photos are out of focus?'];

export const fluxAgentApp: AgentApp = {
  name: 'LumaFlux',
  storageKey: 'lumaflux.agent-chat.v1',
  bridge: window.lumaflux.assistant,
  rules: agentRules,
  riskOf,
  permissionAreas: PERMISSION_AREAS,
  objectIcons: { photo: Image, shoot: Images },
  useWords,
  useSuggestions: () => SUGGESTIONS,
  useOpenSettings: () => useSession().openSettings,
  useAttachable() {
    const open = useFlux(activePhoto), selected = useFlux((state) => state.selected), count = useFlux((state) => targets(state).length);
    return [
      ...(open && !open.missing ? [{ label: 'Open Photo', items: [open.id] }] : []),
      ...(count > 1 ? [{ label: plural(count, 'Selected Photo'), items: selected }] : []),
    ];
  },
  copy: {
    welcomeTitle: 'Ask about your photos',
    welcome: 'It can choose, edit and export photos. Every edit can be undone.',
    pictures: 'Photos the assistant looks at are sent to the provider you choose.',
    attachable: 'Photos, PDF, Word, text, Markdown, CSV or JSON',
    nothingChanged: 'No photos changed.',
    instructions: 'What the assistant should always know about your photos.',
    instructionsPlaceholder: 'For example: Keep skin tones warm. Never crop out the choir.',
    folders: 'Where the assistant can import from and export to.',
    folderUse: 'Import and export',
  },
  outsideApps: {
    description: 'Let AI apps like Claude Code or Codex work in LumaFlux. They follow your rules under Permissions and ask you in their own window when something needs your OK.',
    instruction: ({ command = '' }) => connectInstruction('instruction', command),
    command: ({ command = '' }) => connectInstruction('claude-code', command),
  },
};
