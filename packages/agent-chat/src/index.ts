// Public entry for @lumacast/agent-chat: the assistant's button, chat and
// settings. An app wraps them in `AgentAppProvider` with what is its own.
export { AgentAppProvider } from './app';
export type { AgentApp, AgentWords, Glyph } from './app';
export { cancelAgentPermissionPrompt, denyAllAgentPermissionPrompts, requestAgentPermission } from './permission-queue';
export type { AgentPermissionAnswer, AgentPermissionPrompt } from './permission-queue';
export { AgentChatProvider, useAgentChat, useAgentChatActions, useAgentChatOpen } from './chat/agent-chat-context';
export { AgentChatTrigger } from './chat/agent-chat-trigger';
export { AssistantSettings } from './settings/assistant-settings';
export type { SettingsPart } from './settings/settings-part';
export { clip, conjugate, countPhrase, fields, firstText, isToolCallSettled, lowerFirst, say, sentenceText, summary, text, VERB_FORMS } from './chat/sentence';
export type { NamedObject, Sentence, StepIcon, ToolCallPart, ToolCallSummary } from './chat/sentence';

/** The pop-up has a file of its own: most of it is only needed once the chat is opened. */
export const loadAgentChatPopup = () => import('./chat/agent-chat-popup').then((module) => module.AgentChatPopup.Root);

/** So do the settings, for an app that opens them now and then. */
export const loadAssistantSettings = () => import('./settings/assistant-settings').then((module) => module.AssistantSettings);
