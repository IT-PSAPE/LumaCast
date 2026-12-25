import { AgentAppProvider, AgentChatProvider, cancelAgentPermissionPrompt, denyAllAgentPermissionPrompts, loadAgentChatPopup, loadAssistantSettings, requestAgentPermission, useAgentChatActions, useAgentChatOpen, type SettingsPart } from '@lumacast/agent-chat';
import { useToast } from '@lumacast/ui';
import { Component, lazy, Suspense, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { useFlux } from '../state/store';
import { fluxAgentApp } from './flux-agent-app';

export { AgentChatTrigger as AssistantButton, useAgentChat as useAssistant, useAgentChatActions as useAssistantActions, useAgentChatOpen as useAssistantOpen } from '@lumacast/agent-chat';

/** Around everything that shows or opens the assistant. */
export function AssistantProvider({ children }: { children: ReactNode }) {
  useQuestions();
  useOnScreen();
  return <AgentAppProvider app={fluxAgentApp}><AgentChatProvider>{children}</AgentChatProvider></AgentAppProvider>;
}

/** Tool calls that wait for a person show in the chat. */
function useQuestions() {
  useEffect(() => {
    const { assistant } = window.lumaflux;
    const stop = [
      assistant.onAsk((prompt) => void requestAgentPermission(prompt).then((answer) => assistant.answer(prompt.requestId, answer))),
      assistant.onAskCancelled(cancelAgentPermissionPrompt),
    ];
    return () => {
      for (const end of stop) end();
      denyAllAgentPermissionPrompts();
    };
  }, []);
}

function useOnScreen() {
  const view = useFlux((state) => state.view), shoot = useFlux((state) => state.shoot), photo = useFlux((state) => state.active), selected = useFlux((state) => state.selected);
  useEffect(() => { void window.lumaflux.assistant.setOnScreen({ view, shoot, photo, selected }); }, [view, shoot, photo, selected]);
}

const Settings = lazy(() => loadAssistantSettings().then((Settings) => ({ default: Settings })));
const Popup = lazy(() => loadAgentChatPopup().then((Root) => ({ default: Root })));

/** The chat itself, over the window's bottom right corner. */
export function AssistantChat() {
  const open = useAgentChatOpen(), actions = useAgentChatActions(), { toast } = useToast();
  if (!open) return null;
  return <ChatBoundary onError={() => { actions.close(); toast({ tone: 'error', title: 'The chat stopped. Open it again to go on.' }); }}>
    <Suspense fallback={null}><Popup /></Suspense>
  </ChatBoundary>;
}

/** An error in the chat closes the chat, not the window around it. */
class ChatBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, { componentStack }: ErrorInfo) {
    console.error('The chat failed:', error, componentStack);
    this.props.onError();
  }
  render() { return this.state.failed ? null : this.props.children; }
}

/** The assistant's part of Settings. */
export function AssistantSettings(props: { part?: SettingsPart }) {
  return <Suspense fallback={null}><Settings {...props} /></Suspense>;
}
