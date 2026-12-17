import type { ReactNode } from 'react';
import { Broadcast, Record, ShareNetwork, VideoCamera, YoutubeLogo } from '@phosphor-icons/react';
import { ClockCounterClockwise } from '@lumacast/ui';
import type { ChannelKind } from './channel-visibility';

/** One glyph per channel, used by its card and by the Add channel menu. */
export const CHANNEL_ICONS: Readonly<Record<ChannelKind, ReactNode>> = {
  youtube: <YoutubeLogo />,
  zoom: <VideoCamera />,
  recording: <Record />,
  ndi: <ShareNetwork />,
  replay: <ClockCounterClockwise />,
  custom: <Broadcast />,
};
