import { createContext, useContext, type ReactNode } from 'react';

/** Puts a prompt in the assistant's message box and opens it, without sending. */
export type AskAssistant = (prompt: string) => void;

const AskAssistantContext = createContext<AskAssistant | null>(null);

/**
 * The shell owns the assistant, so it hands this down: features that offer
 * "Ask Assistant" read it here instead of reaching into the assistant feature.
 */
export function AskAssistantProvider({ value, children }: { value: AskAssistant; children: ReactNode }) {
  return <AskAssistantContext.Provider value={value}>{children}</AskAssistantContext.Provider>;
}

/** Null where no assistant is mounted; callers leave their button out. */
export function useAskAssistant(): AskAssistant | null {
  return useContext(AskAssistantContext);
}
