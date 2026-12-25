import type OpenAI from 'openai';
import type {
  AssistantPart,
  ProviderAdapterOptions,
  ProviderChatRequest,
  ProviderMessage,
  ProviderPicture,
  ProviderStopReason,
  ProviderStreamEvent,
} from './types';
import { classifySdkError, pictureUrl, toolCallPart } from './sdk-shared';
import { loadOpenAI } from './sdks';

const REQUEST_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 2;

function toInputImages(pictures: readonly ProviderPicture[] | undefined): OpenAI.Responses.ResponseInputImage[] {
  return (pictures ?? []).map((picture) => ({ type: 'input_image', detail: 'auto', image_url: pictureUrl(picture) }));
}

function toResponsesInput(messages: ProviderMessage[]): OpenAI.Responses.ResponseInput {
  const input: OpenAI.Responses.ResponseInput = [];
  for (const message of messages) {
    if (message.role === 'user') {
      const images = toInputImages(message.pictures);
      const text: OpenAI.Responses.ResponseInputText[] = message.content ? [{ type: 'input_text', text: message.content }] : [];
      input.push({ role: 'user', content: images.length > 0 ? [...text, ...images] : message.content });
      continue;
    }
    if (message.role === 'assistant') {
      const text = message.parts
        .filter((part): part is Extract<AssistantPart, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('');
      if (text) input.push({ role: 'assistant', content: text });
      for (const part of message.parts) {
        if (part.type === 'tool_call') {
          input.push({ type: 'function_call', call_id: part.id, name: part.name, arguments: part.rawArguments });
        }
      }
      continue;
    }
    for (const result of message.results) {
      input.push({ type: 'function_call_output', call_id: result.toolCallId, output: result.pictures?.length ? [{ type: 'input_text', text: result.content }, ...toInputImages(result.pictures)] : result.content });
    }
  }
  return input;
}

const classifyError = (error: unknown, signal?: AbortSignal) => classifySdkError(error, signal, loadOpenAI());

function stopReason(
  response: OpenAI.Responses.Response,
  completed: boolean,
  assistant: AssistantPart[],
  pendingCount: number,
  sawRefusal: boolean,
  sawIncompleteCall: boolean,
): ProviderStopReason {
  if (response.incomplete_details?.reason === 'max_output_tokens') return 'max_tokens';
  if (response.incomplete_details?.reason === 'content_filter') return 'refusal';
  if (response.error || response.incomplete_details?.reason) return 'other';
  if (sawRefusal || response.output.some((item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'))) return 'refusal';
  if (!completed || response.status !== 'completed' || pendingCount > 0 || sawIncompleteCall) return 'other';
  const calls = response.output.filter((item) => item.type === 'function_call');
  const streamedCalls = assistant.filter((part) => part.type === 'tool_call');
  if (calls.length !== streamedCalls.length || new Set(calls.map((call) => call.call_id)).size !== calls.length
    || streamedCalls.some((part) => part.parseError !== null)
    || calls.some((call) => {
      const part = streamedCalls.find((candidate) => candidate.id === call.call_id);
      return (call.status !== undefined && call.status !== 'completed') || !part || part.name !== call.name || part.rawArguments !== call.arguments;
    })) {
    return 'other';
  }
  return calls.length > 0 ? 'tool_use' : 'end_turn';
}

interface PendingToolCall {
  callId: string;
  name: string;
  arguments: string;
}

export class OpenAiResponsesAdapter {
  private readonly client: OpenAI;

  constructor(options: ProviderAdapterOptions) {
    this.client = new (loadOpenAI())({
      apiKey: options.apiKey,
      baseURL: options.baseUrl ?? undefined,
      maxRetries: MAX_RETRIES,
      timeout: REQUEST_TIMEOUT_MS,
    });
  }

  async *chat(request: ProviderChatRequest): AsyncIterable<ProviderStreamEvent> {
    const tools: OpenAI.Responses.FunctionTool[] = request.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      strict: false,
    }));
    const params: OpenAI.Responses.ResponseCreateParamsStreaming = {
      model: request.model,
      instructions: request.system,
      input: toResponsesInput(request.messages),
      stream: true,
      max_output_tokens: request.maxOutputTokens ?? undefined,
      ...(tools.length ? { tools, tool_choice: 'auto' as const } : {}),
    };
    const textChunks: string[] = [];
    const pending = new Map<string, PendingToolCall>();
    const assistant: AssistantPart[] = [];
    let sawRefusal = false;
    let sawIncompleteCall = false;

    try {
      const stream = await this.client.responses.create(params, { signal: request.signal });
      for await (const event of stream) {
        switch (event.type) {
          case 'response.output_text.delta':
            textChunks.push(event.delta);
            yield { type: 'text_delta', text: event.delta };
            break;
          case 'response.refusal.delta':
          case 'response.refusal.done':
            sawRefusal = true;
            break;
          case 'response.output_item.added':
            if (event.item.type === 'function_call') {
              const itemId = event.item.id ?? event.item.call_id;
              pending.set(itemId, { callId: event.item.call_id, name: event.item.name, arguments: event.item.arguments ?? '' });
            }
            break;
          case 'response.function_call_arguments.delta': {
            const toolCall = pending.get(event.item_id);
            if (toolCall) {
              toolCall.arguments += event.delta;
            }
            break;
          }
          case 'response.output_item.done':
            if (event.item.type === 'function_call') {
              if (event.item.status !== undefined && event.item.status !== 'completed') sawIncompleteCall = true;
              const itemId = event.item.id ?? event.item.call_id;
              const toolCall = pending.get(itemId) ?? {
                callId: event.item.call_id,
                name: event.item.name,
                arguments: event.item.arguments,
              };
              const rawArguments = event.item.arguments || toolCall.arguments;
              const part = toolCallPart(toolCall.callId, toolCall.name, rawArguments);
              assistant.push(part);
              pending.delete(itemId);
              yield { ...part, type: 'tool_call_end' };
            }
            break;
          case 'response.completed':
          case 'response.incomplete': {
            const text = textChunks.join('');
            if (text) assistant.unshift({ type: 'text', text });
            if (event.response.usage) {
              yield {
                type: 'usage',
                inputTokens: event.response.usage.input_tokens,
                outputTokens: event.response.usage.output_tokens,
              };
            }
            yield {
              type: 'done',
              stopReason: stopReason(event.response, event.type === 'response.completed', assistant, pending.size, sawRefusal, sawIncompleteCall),
              assistant,
            };
            return;
          }
          case 'error':
            yield { type: 'error', code: event.code === 'rate_limit_exceeded' ? 'rate_limit' : 'provider', message: event.message };
            return;
          case 'response.failed':
            yield {
              type: 'error',
              code: event.response.error?.code === 'rate_limit_exceeded' ? 'rate_limit' : 'provider',
              message: event.response.error?.message ?? 'OpenCode Zen response failed',
            };
            return;
          default:
            break;
        }
      }
      yield { type: 'error', code: 'provider', message: 'OpenCode Zen response stream ended before completion' };
    } catch (error) {
      const classified = classifyError(error, request.signal);
      yield { type: 'error', ...classified };
    }
  }
}
