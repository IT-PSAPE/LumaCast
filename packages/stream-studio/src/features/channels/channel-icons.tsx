/// <reference types="vite/client" />
import type { ReactNode } from 'react';
import { Broadcast, Record, ShareNetwork } from '@phosphor-icons/react';
import { ClockCounterClockwise } from '@lumacast/ui';
import youtubeLogo from '../../assets/youtube/youtube-logo.svg';
import zoomLogo from '../../assets/zoom/zoom-app-logo.svg';
import type { ChannelKind } from './channel-visibility';

/** One picture per channel, used by its card and by the Add channel menu. YouTube and Zoom wear their own logos. */
export const CHANNEL_ICONS: Readonly<Record<ChannelKind, ReactNode>> = {
  youtube: <img src={youtubeLogo} alt="" draggable={false} className="object-contain" />,
  zoom: <img src={zoomLogo} alt="" draggable={false} />,
  recording: <Record weight="fill" />,
  ndi: <ShareNetwork />,
  replay: <ClockCounterClockwise />,
  custom: <Broadcast />,
};
