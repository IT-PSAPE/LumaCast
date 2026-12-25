import type { AssistantPart, ProviderAdapterOptions, ProviderChatRequest, ProviderMessage, ProviderPicture, ProviderStopReason, ProviderStreamEvent } from './types';
import { withRequestTimeout } from './request-timeout';
import { errorCodeFromBody, isConnectionError } from './sdk-shared';

const REQUEST_TIMEOUT_MS = 120_000;

interface GoogleGeminiDependencies {
  fetch: typeof fetch;
  requestTimeoutMs: number;
}

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name?: string; args?: unknown };
  functionResponse?: { name: string; response: { result: string } };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiStreamChunk {
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{
    index?: number;
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  error?: { message?: string };
}

function toInlineParts(pictures: readonly ProviderPicture[] | undefined): GeminiPart[] {
  return (pictures ?? []).map(({ mimeType, data }) => ({ inlineData: { mimeType, data } }));
}

function toGeminiContents(messages: ProviderMessage[]): GeminiContent[] {
  const toolNames = new Map<string, string>();
  const contents: GeminiContent[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      contents.push({ role: 'user', parts: [...(message.content || !message.pictures?.length ? [{ text: message.content }] : []), ...toInlineParts(message.pictures)] });
      continue;
    }
    if (message.role === 'assistant') {
      const parts: GeminiPart[] = [];
      for (const part of message.parts) {
        if (part.type === 'text') {
          parts.push({ text: part.text });
        } else {
          toolNames.set(part.id, part.name);
          parts.push({ functionCall: { name: part.name, args: part.arguments } });
        }
      }
      contents.push({ role: 'model', parts });
      continue;
    }
    contents.push({
      role: 'user',
      // Every response first: Gemini counts them against the calls they answer.
      parts: [
        ...message.results.map((result) => ({
          functionResponse: {
            name: toolNames.get(result.toolCallId) ?? result.toolCallId,
            response: { result: result.content },
          },
        })),
        ...message.results.flatMap((result) => toInlineParts(result.pictures)),
      ],
    });
  }
  return contents;
}

function mapStopReason(reason: string | undefined, hasToolCalls: boolean): ProviderStopReason {
  if (reason === 'MAX_TOKENS') return 'max_tokens';
  if (reason === 'SAFETY' || reason === 'BLOCKLIST' || reason === 'PROHIBITED_CONTENT') return 'refusal';
  if (reason === 'STOP') return hasToolCalls ? 'tool_use' : 'end_turn';
  return 'other';
}

async function* readSseData(response: Response): AsyncIterable<string> {
  if (!response.body) throw new Error('Gemini returned an empty response body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      completed = done;
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data === '[DONE]') return;
        if (data) yield data;
      }
      if (done) break;
    }
    const trailing = buffer.trim();
    if (trailing.startsWith('data:')) {
      const data = trailing.slice(5).trimStart();
      if (data && data !== '[DONE]') yield data;
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function errorCodeForStatus(status: number): 'auth' | 'rate_limit' | 'invalid_model' | 'provider' {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'invalid_model';
  if (status === 429) return 'rate_limit';
  return 'provider';
}

export class GoogleGeminiAdapter {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly requestTimeoutMs: number;

  constructor(options: ProviderAdapterOptions, dependencies?: Partial<GoogleGeminiDependencies>) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.fetcher = dependencies?.fetch ?? globalThis.fetch;
    this.requestTimeoutMs = dependencies?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async *chat(request: ProviderChatRequest): AsyncIterable<ProviderStreamEvent> {
    const body = {
      systemInstruction: { parts: [{ text: request.system }] },
      contents: toGeminiContents(request.messages),
      ...(request.tools.length ? {
        tools: [{
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parametersJsonSchema: tool.inputSchema,
          })),
        }],
        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      } : {}),
      ...(request.maxOutputTokens == null ? {} : { generationConfig: { maxOutputTokens: request.maxOutputTokens } }),
    };

    let response: Response;
    const timeout = withRequestTimeout(request.signal, this.requestTimeoutMs);
    const failure = (error: unknown, fallback: 'network' | 'provider'): ProviderStreamEvent => ({
      type: 'error',
      code: request.signal.aborted ? 'aborted' : timeout.didTimeout() || isConnectionError(error) ? 'network' : fallback,
      message: timeout.didTimeout() ? `Request timed out after ${this.requestTimeoutMs}ms` : error instanceof Error ? error.message : String(error),
    });
    try {
      response = await this.fetcher(
        `${this.baseUrl}/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify(body),
          signal: timeout.signal,
        },
      );
    } catch (error) {
      const event = failure(error, 'network');
      timeout.dispose();
      yield event;
      return;
    }

    if (!response.ok) {
      try {
        const message = await response.text();
        const code = errorCodeFromBody(response.status, message) ?? errorCodeForStatus(response.status);
        yield { type: 'error', code, message: message || response.statusText || `HTTP ${response.status}` };
      } catch (error) {
        yield failure(error, 'provider');
      } finally {
        timeout.dispose();
      }
      return;
    }

    try {
      const assistant: AssistantPart[] = [];
      const textChunks: string[] = [];
      let finishReason: string | undefined;
      let promptBlocked = false;
      let ambiguousCandidates = false;
      let usage: { inputTokens: number | null; outputTokens: number | null } | null = null;
      let toolCallSequence = 0;

      for await (const data of readSseData(response)) {
        const chunk = JSON.parse(data) as GeminiStreamChunk;
        if (chunk.error) {
          yield { type: 'error', code: 'provider', message: chunk.error.message || 'Gemini stream failed' };
          return;
        }
        const blockReason = chunk.promptFeedback?.blockReason;
        if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') promptBlocked = true;
        if ((chunk.candidates?.length ?? 0) > 1 || chunk.candidates?.some((candidate) => candidate.index !== undefined && candidate.index !== 0)) {
          ambiguousCandidates = true;
        }
        for (const candidate of ambiguousCandidates ? [] : (chunk.candidates ?? [])) {
          // A later STOP cannot make an earlier incomplete or blocked
          // candidate safe to execute.
          if (candidate.finishReason && (finishReason === undefined || finishReason === 'STOP' || candidate.finishReason !== 'STOP')) {
            finishReason = candidate.finishReason;
          }
          for (const part of candidate.content?.parts ?? []) {
            if (part.text) {
              textChunks.push(part.text);
              yield { type: 'text_delta', text: part.text };
            }
            if (part.functionCall?.name) {
              const id = `gemini-call-0-${toolCallSequence}`;
              toolCallSequence += 1;
              const rawArguments = JSON.stringify(part.functionCall.args ?? {});
              const toolPart: Extract<AssistantPart, { type: 'tool_call' }> = {
                type: 'tool_call',
                id,
                name: part.functionCall.name,
                arguments: part.functionCall.args ?? {},
                rawArguments,
                parseError: null,
              };
              yield { ...toolPart, type: 'tool_call_end' };
              assistant.push(toolPart);
            }
          }
        }
        if (chunk.usageMetadata) {
          usage = {
            inputTokens: chunk.usageMetadata.promptTokenCount ?? null,
            outputTokens: chunk.usageMetadata.candidatesTokenCount ?? null,
          };
        }
      }

      if (!finishReason && !promptBlocked && !ambiguousCandidates) {
        yield { type: 'error', code: 'provider', message: 'OpenCode Zen Gemini stream ended before completion' };
        return;
      }
      const text = textChunks.join('');
      if (text) assistant.unshift({ type: 'text', text });
      if (usage) yield { type: 'usage', ...usage };
      const stopReason = promptBlocked ? 'refusal' : ambiguousCandidates ? 'other' : mapStopReason(finishReason, assistant.some((part) => part.type === 'tool_call'));
      yield { type: 'done', stopReason, assistant };
    } catch (error) {
      yield failure(error, 'provider');
    } finally {
      timeout.dispose();
    }
  }
}
