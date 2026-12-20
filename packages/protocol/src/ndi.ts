import { isNdiFrameRate, NDI_DEFAULT_FRAME_RATE, NDI_OUTPUT_NAMES, ndiOutputRecord } from './ndi-observability';
import type { NdiFrameRate, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName } from './ndi-observability';

export const NDI_OUTPUT_WIDTH = 1920;
export const NDI_OUTPUT_HEIGHT = 1080;
export const NDI_VIDEO_FRAME_RATE_N = 30_000;
export const NDI_VIDEO_FRAME_RATE_D = 1_001;
export const NDI_VIDEO_FRAME_INTERVAL_MS = 1_000 * NDI_VIDEO_FRAME_RATE_D / NDI_VIDEO_FRAME_RATE_N;

export function ndiVideoFrameRate(rate?: NdiFrameRate): { frameRateN: number; frameRateD: number } {
  return rate === undefined || rate === NDI_DEFAULT_FRAME_RATE
    ? { frameRateN: NDI_VIDEO_FRAME_RATE_N, frameRateD: NDI_VIDEO_FRAME_RATE_D }
    : { frameRateN: rate, frameRateD: 1 };
}

export function ndiVideoFrameIntervalMs(rate?: NdiFrameRate): number {
  const { frameRateN, frameRateD } = ndiVideoFrameRate(rate);
  return 1_000 * frameRateD / frameRateN;
}
type PartialNdiOutputConfigMap = Partial<Record<NdiOutputName, Partial<NdiOutputConfig>>>;

export interface NdiOutputDefinition extends NdiOutputConfig {
  output: NdiOutputName;
  width: number;
  height: number;
}

const DEFAULT_SENDER_NAMES: Record<NdiOutputName, string> = {
  audience: 'LumaCast - Audience',
  stage: 'LumaCast - Stage',
  'aux-1': 'LumaCast - Output 3',
  'aux-2': 'LumaCast - Output 4',
};

export const NDI_OUTPUT_DEFINITIONS: Record<NdiOutputName, NdiOutputDefinition> = ndiOutputRecord((output) => ({
  output,
  senderName: DEFAULT_SENDER_NAMES[output],
  width: NDI_OUTPUT_WIDTH,
  height: NDI_OUTPUT_HEIGHT,
  withAlpha: false,
}));

export const NDI_OUTPUT_ORDER: readonly NdiOutputName[] = NDI_OUTPUT_NAMES;

export function createDefaultNdiOutputConfigs(): NdiOutputConfigMap {
  return ndiOutputRecord((name) => ({
    senderName: NDI_OUTPUT_DEFINITIONS[name].senderName,
    withAlpha: NDI_OUTPUT_DEFINITIONS[name].withAlpha,
  }));
}

function normalizeOutputConfigEntry(
  entry: Partial<NdiOutputConfig> | undefined,
  fallback: NdiOutputConfig,
): NdiOutputConfig {
  const senderName = typeof entry?.senderName === 'string' && entry.senderName.trim()
    ? entry.senderName.trim()
    : fallback.senderName;
  const withAlpha = typeof entry?.withAlpha === 'boolean'
    ? entry.withAlpha
    : fallback.withAlpha;
  return { senderName, withAlpha, ...(isNdiFrameRate(entry?.frameRate) ? { frameRate: entry.frameRate } : {}) };
}

export function normalizeNdiOutputConfigs(configs?: PartialNdiOutputConfigMap | null): NdiOutputConfigMap {
  const defaults = createDefaultNdiOutputConfigs();
  return ndiOutputRecord((name) => normalizeOutputConfigEntry(configs?.[name], defaults[name]));
}

export function migrateLegacyNdiOutputConfigs(configs?: PartialNdiOutputConfigMap | null): NdiOutputConfigMap {
  const normalized = normalizeNdiOutputConfigs(configs);
  return ndiOutputRecord((name) => ({
    senderName: normalized[name].senderName,
    withAlpha: NDI_OUTPUT_DEFINITIONS[name].withAlpha,
  }));
}
