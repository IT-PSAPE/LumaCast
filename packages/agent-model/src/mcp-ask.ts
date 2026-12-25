/** A person's answer to a question put to them in an outside app (MCP elicitation). */
export type McpAskAnswer = 'once' | 'always' | 'no';

const ANSWERS: Readonly<Record<string, McpAskAnswer>> = { 'Allow once': 'once', 'Always allow': 'always', Block: 'no' };

/** How long a person has to answer in their app; the SDK's own default would give up after a minute. */
export const MCP_ASK_TIMEOUT_MS = 10 * 60_000;

/** The form that goes with the question. */
export const MCP_ASK_SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string', title: 'Answer', enum: Object.keys(ANSWERS) } },
  required: ['answer'],
} satisfies { type: 'object'; properties: Record<string, { type: 'string'; title: string; enum: string[] }>; required: string[] };

/** Anything but a clear yes is a no. */
export function readMcpAnswer({ action, content }: { action: string; content?: Record<string, unknown> | undefined }): McpAskAnswer {
  const answer = action === 'accept' ? content?.answer : undefined;
  return typeof answer === 'string' && Object.hasOwn(ANSWERS, answer) ? ANSWERS[answer]! : 'no';
}
