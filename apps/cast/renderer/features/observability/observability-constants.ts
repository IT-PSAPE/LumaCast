import type { NdiFrameDropReason, NdiOutputName } from '@lumacast/protocol';
import type { ObsEventCategory, ObsEventLevel } from '../../contexts/observability-port';
import type { WorkbenchMode } from '../../types/ui';

export const OUTPUT_TITLES: Record<NdiOutputName, string> = {
  audience: 'Audience',
  stage: 'Stage',
  'aux-1': 'NDI output 3',
  'aux-2': 'NDI output 4',
};

/** As in the toolbar and its More views menu. */
export const PAGE_TITLES: Record<WorkbenchMode, string> = {
  show: 'Show',
  stream: 'Stream',
  'item-editor': 'Edit',
  'theme-editor': 'Themes',
  'overlay-editor': 'Overlay',
  'stage-editor': 'Stage',
  'automation-editor': 'Automations',
  settings: 'Settings',
};

/** Every one of these is recorded somewhere, in the order they are offered. */
export const CATEGORY_TITLES: Record<ObsEventCategory, string> = {
  stream: 'Stream',
  recording: 'Recording',
  ndi: 'NDI',
  slide: 'Slides',
  layer: 'Layers',
  overlay: 'Overlays',
  playback: 'Playback',
  automation: 'Automations',
  system: 'System',
};

export const LEVEL_TITLES: Record<ObsEventLevel, string> = { info: 'Info', warn: 'Warning', error: 'Error' };

export const DROP_REASONS: Record<NdiFrameDropReason, string> = {
  backpressure: 'Still sending the last frame',
  ackTimeout: 'No answer in time',
  captureFailed: 'Picture not captured',
  bitmapFailed: 'Picture not converted',
  invalidPayload: 'Unreadable picture',
  outputDisabled: 'Output off',
  senderUnavailable: 'Sender not running',
  nativeSendFailed: 'Refused by NDI',
};
