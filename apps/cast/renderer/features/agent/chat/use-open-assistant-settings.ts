import { useWorkbench } from '@renderer/contexts/workbench-context';
import { useAgentChat } from './agent-chat-context';

/** Leaves the chat for Settings › Assistant. */
export function useOpenAssistantSettings(): () => void {
  const { actions } = useAgentChat();
  const { actions: workbench } = useWorkbench();
  return () => {
    actions.close();
    workbench.setSettingsTab('assistant');
    workbench.setWorkbenchMode('settings');
  };
}
