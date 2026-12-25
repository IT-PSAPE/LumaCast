import type Anthropic from '@anthropic-ai/sdk';
import type { AgentModelInfo } from '@lumacast/agent-model';
import { classifySdkError, toolCallPart } from './sdk-shared';
import { loadAnthropic } from './sdks';
import { ProviderError } from './types';
import type {
  AssistantPart,
  ProviderAdapter,
  ProviderAdapterOptions,
  ProviderChatRequest,
  ProviderMessage,
  ProviderPicture,
  ProviderStopReason,
  ProviderStreamEvent,
  ProviderToolDefinition,
} from './types';

const REQUEST_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 2;
const DEFAULT_MAX_OUTPUT_TOKENS = 8192;

type ToolCallPart = Extract<AssistantPart, { type: 'tool_call' }>;

// ---------------------------------------------------------------------------
// Pure mapping helpers (no SDK client needed — kept as module-level functions
// so they're trivially unit-testable and don't accidentally reach for `this`).
// ---------------------------------------------------------------------------

function toAnthropicImages(pictures: readonly ProviderPicture[] | undefined): Anthropic.ImageBlockParam[] {
  return (pictures ?? []).map(({ mimeType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data } }));
}

function toAnthropicMessages(messages: ProviderMessage[]): Anthropic.MessageParam[] {
  return messages.map((message): Anthropic.MessageParam => {
    if (message.role === 'user') {
      const images = toAnthropicImages(message.pictures);
      if (images.length === 0) return { role: 'user', content: message.content };
      return { role: 'user', content: message.content ? [...images, { type: 'text', text: message.content }] : images };
    }
    if (message.role === 'assistant') {
      const content: Anthropic.ContentBlockParam[] = message.parts.map((part) => {
        if (part.type === 'text') {
          return { type: 'text', text: part.text };
        }
        return { type: 'tool_use', id: part.id, name: part.name, input: part.arguments };
      });
      return { role: 'assistant', content };
    }
    // 'tool_results' — always folded into ONE user message carrying every
    // result for the preceding assistant turn's tool calls, never split
    // across multiple messages (splitting would silently train the model
    // away from parallel tool use).
    const content: Anthropic.ToolResultBlockParam[] = message.results.map((result) => ({
      type: 'tool_result',
      tool_use_id: result.toolCallId,
      content: result.pictures?.length ? [{ type: 'text', text: result.content }, ...toAnthropicImages(result.pictures)] : result.content,
      is_error: result.isError,
    }));
    return { role: 'user', content };
  });
}

function toAnthropicTool(tool: ProviderToolDefinition): Anthropic.Tool {
  return {
    name: tool.name,
    description: tool.description,
    // `ProviderToolDefinition.inputSchema` is the provider-neutral `JsonSchema`
    // (`{[key: string]: unknown}`); the Anthropic SDK's `Tool.InputSchema`
    // additionally requires a literal `type: 'object'`, which every tool
    // schema in this codebase already satisfies by construction.
    input_schema: tool.inputSchema as unknown as Anthropic.Tool['input_schema'],
  };
}

function mapStopReason(stopReason: Anthropic.StopReason | null): ProviderStopReason {
  switch (stopReason) {
    case 'end_turn':
      return 'end_turn';
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    case 'refusal':
      return 'refusal';
    // 'pause_turn', 'stop_sequence', 'model_context_window_exceeded', and null
    // (should never reach here for a completed message) all fold to 'other'.
    default:
      return 'other';
  }
}

function buildAssistantParts(content: Anthropic.ContentBlock[], finishedToolCalls: Map<string, ToolCallPart>): AssistantPart[] {
  const parts: AssistantPart[] = [];
  for (const block of content) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text });
    } else if (block.type === 'tool_use') {
      const part = finishedToolCalls.get(block.id);
      if (part) parts.push(part);
    }
    // Other block types (thinking, redacted_thinking, server-tool blocks,
    // etc.) are intentionally not represented in the provider-neutral
    // `AssistantPart` union.
  }
  return parts;
}

const classifyError = (error: unknown, signal?: AbortSignal) => classifySdkError(error, signal, loadAnthropic());

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class AnthropicAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const;

  private readonly client: Anthropic;

  constructor(options: ProviderAdapterOptions) {
    this.client = new (loadAnthropic())({
      apiKey: options.apiKey,
      baseURL: options.baseUrl ?? undefined,
      maxRetries: MAX_RETRIES,
      timeout: REQUEST_TIMEOUT_MS,
    });
  }

  async listModels(signal?: AbortSignal): Promise<AgentModelInfo[]> {
    try {
      const models: AgentModelInfo[] = [];
      for await (const model of this.client.models.list(undefined, { signal })) {
        models.push({
          id: model.id,
          label: model.display_name,
          contextWindow: model.max_input_tokens,
          maxOutputTokens: model.max_tokens,
          supportsTools: true,
          ...(model.capabilities?.image_input ? { supportsPictures: model.capabilities.image_input.supported } : {}),
          isFree: false,
          vendor: 'anthropic',
        });
      }
      return models;
    } catch (error) {
      const { code, message } = classifyError(error, signal);
      throw new ProviderError(code, message);
    }
  }

  async validateModel(modelId: string, signal?: AbortSignal): Promise<'valid' | 'not-found' | 'unknown'> {
    try {
      await this.client.models.retrieve(modelId, undefined, { signal });
      return 'valid';
    } catch (error) {
      if (error instanceof loadAnthropic().NotFoundError) return 'not-found';
      return 'unknown';
    }
  }

  async *chat(request: ProviderChatRequest): AsyncIterable<ProviderStreamEvent> {
    const tools = request.tools.map(toAnthropicTool);
    const params: Anthropic.MessageCreateParamsStreaming = {
      model: request.model,
      system: request.system,
      messages: toAnthropicMessages(request.messages),
      max_tokens: request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      cache_control: { type: 'ephemeral' },
      stream: true,
      // Only newest models reject forced tool use, so tool_choice is always
      // 'auto' — never 'any'/'tool'. `thinking` is omitted entirely so the
      // same request shape works whether or not the model thinks by default.
      ...(tools.length > 0 ? { tools, tool_choice: { type: 'auto' as const } } : {}),
    };

    const stream = this.client.messages.stream(params, { signal: request.signal });

    // Content-block index -> in-progress tool call (streaming state).
    const pendingToolCalls = new Map<number, { id: string; name: string; json: string }>();
    // Tool-call id -> finished call, kept for the whole request so the
    // `done` event's assistant parts can carry the same rawArguments/
    // parseError that were already streamed via tool_call_end.
    const finishedToolCalls = new Map<string, ToolCallPart>();
    const stopReasons = new Set<Anthropic.StopReason>();

    try {
      for await (const event of stream) {
        switch (event.type) {
          case 'content_block_start': {
            const block = event.content_block;
            if (block.type === 'tool_use') {
              pendingToolCalls.set(event.index, { id: block.id, name: block.name, json: '' });
            }
            break;
          }
          case 'content_block_delta': {
            const delta = event.delta;
            if (delta.type === 'text_delta') {
              yield { type: 'text_delta', text: delta.text };
            } else if (delta.type === 'input_json_delta') {
              const pending = pendingToolCalls.get(event.index);
              if (pending) {
                pending.json += delta.partial_json;
              }
            }
            // Other delta types (thinking_delta, signature_delta,
            // citations_delta) aren't part of this provider-neutral contract.
            break;
          }
          case 'content_block_stop': {
            const pending = pendingToolCalls.get(event.index);
            if (pending) {
              const part = toolCallPart(pending.id, pending.name, pending.json);
              finishedToolCalls.set(part.id, part);
              yield { ...part, type: 'tool_call_end' };
              pendingToolCalls.delete(event.index);
            }
            break;
          }
          case 'message_delta': {
            if (event.delta.stop_reason) stopReasons.add(event.delta.stop_reason);
            yield {
              type: 'usage',
              inputTokens: event.usage.input_tokens ?? null,
              outputTokens: event.usage.output_tokens ?? null,
            };
            if (event.delta.stop_reason === 'refusal' && event.delta.stop_details?.explanation) {
              yield { type: 'text_delta', text: event.delta.stop_details.explanation };
            }
            break;
          }
          default:
            break;
        }
      }

      const finalMessage = await stream.finalMessage();
      const toolBlocks = finalMessage.content.filter((block) => block.type === 'tool_use');
      if (pendingToolCalls.size > 0 || toolBlocks.length !== finishedToolCalls.size || toolBlocks.some((block) => !finishedToolCalls.has(block.id))) {
        yield { type: 'error', code: 'provider', message: 'Anthropic stream ended with an incomplete tool call' };
        return;
      }
      const malformedCall = [...finishedToolCalls.values()].some((part) => part.parseError !== null);
      const reason = mapStopReason(finalMessage.stop_reason);
      yield {
        type: 'done',
        stopReason: stopReasons.size > 1 || (reason === 'tool_use' && malformedCall) ? 'other' : reason,
        assistant: buildAssistantParts(finalMessage.content, finishedToolCalls),
      };
    } catch (error) {
      const { code, message } = classifyError(error, request.signal);
      yield { type: 'error', code, message };
    }
  }
}
