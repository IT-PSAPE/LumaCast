// The three agent actions that read a file by path. They take a raw path
// rather than a `cast-media:` import capability precisely because no user
// gesture produced them: main authorizes the path against the folders the
// person allowed before reading a single byte.
import type { MediaAssetType } from '@lumacast/composition';
import { child, expectEnum, expectNonEmptyString, expectString, fail, isRecord, rejectUnknownKeys, type CodecContext, type Id } from '@lumacast/kernel';

export interface AgentImportMediaInput {
  path: string;
  name?: string;
  type?: MediaAssetType;
}

export interface AgentReplaceMediaSourceInput {
  id: Id;
  path: string;
}

export interface AgentExtractDocumentInput {
  path: string;
  maxChars?: number;
}

/** The agent-facing projection of `DocumentExtractionResult` (`@lumacast/agent-host`). */
export interface AgentDocumentText {
  fileName: string;
  kind: string;
  text: string;
  charCount: number;
  truncated: boolean;
  pageCount: number | null;
  title: string | null;
}

const MEDIA_ASSET_TYPES: readonly MediaAssetType[] = ['image', 'video', 'audio'];

export function decodeAgentImportMediaInput(value: unknown, context: CodecContext): AgentImportMediaInput {
  if (!isRecord(value)) fail(context, 'agent import media input must be an object');
  rejectUnknownKeys(value, context, ['path', 'name', 'type']);
  const input: AgentImportMediaInput = { path: expectNonEmptyString(value.path, context, 'path') };
  if (value.name !== undefined) input.name = expectString(value.name, context, 'name');
  if (value.type !== undefined) input.type = expectEnum(value.type, context, 'type', MEDIA_ASSET_TYPES);
  return input;
}

export function decodeAgentReplaceMediaSourceInput(value: unknown, context: CodecContext): AgentReplaceMediaSourceInput {
  if (!isRecord(value)) fail(context, 'agent replace media source input must be an object');
  rejectUnknownKeys(value, context, ['id', 'path']);
  return {
    id: expectNonEmptyString(value.id, context, 'id') as Id,
    path: expectNonEmptyString(value.path, context, 'path'),
  };
}

export function decodeAgentExtractDocumentInput(value: unknown, context: CodecContext): AgentExtractDocumentInput {
  if (!isRecord(value)) fail(context, 'agent extract document input must be an object');
  rejectUnknownKeys(value, context, ['path', 'maxChars']);
  const input: AgentExtractDocumentInput = { path: expectNonEmptyString(value.path, context, 'path') };
  if (value.maxChars !== undefined) {
    if (typeof value.maxChars !== 'number' || !Number.isFinite(value.maxChars) || value.maxChars <= 0) {
      fail(child(context, 'maxChars'), `must be a positive finite number, got ${String(value.maxChars)}`);
    }
    input.maxChars = Math.floor(value.maxChars);
  }
  return input;
}
