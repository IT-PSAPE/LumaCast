import { Broadcast, FileAudio, FileVideo, Globe, Headphones, Image as ImageIcon, Images, Layout, Microphone, Monitor, MonitorPlay, PresentationChart, AppWindow, StackSimple, Webcam } from '@phosphor-icons/react';
import { TextT } from '@lumacast/ui';
import type { MediaKind, SourceKind, StreamSource } from '@lumacast/stream-model';

/** Icon shown for a source of the given kind in the sources dock, mixer, and source properties panel. */
export function sourceIcon(kind: SourceKind, mediaKind?: MediaKind) {
  if (kind === 'display') return <Monitor className="size-icon-md" />;
  if (kind === 'window') return <AppWindow className="size-icon-md" />;
  if (kind === 'camera') return <Webcam className="size-icon-md" />;
  if (kind === 'microphone') return <Microphone className="size-icon-md" />;
  if (kind === 'desktop-audio' || kind === 'application-audio') return <Headphones className="size-icon-md" />;
  if (kind === 'image') return <ImageIcon className="size-icon-md" />;
  if (kind === 'slideshow') return <Images className="size-icon-md" />;
  if (kind === 'presentation') return <PresentationChart className="size-icon-md" />;
  if (kind === 'media') return mediaKind === 'audio' ? <FileAudio className="size-icon-md" /> : <FileVideo className="size-icon-md" />;
  if (kind === 'online-video') return <MonitorPlay className="size-icon-md" />;
  if (kind === 'browser' || kind === 'ndi') return <Globe className="size-icon-md" />;
  if (kind === 'host-feed') return <Broadcast className="size-icon-md" />;
  if (kind === 'text') return <TextT className="size-icon-md" />;
  if (kind === 'scene') return <Layout className="size-icon-md" />;
  return <StackSimple className="size-icon-md" />;
}

export function supportsSourceTransform(source: StreamSource): boolean {
  return source.kind !== 'microphone' && source.kind !== 'desktop-audio' && source.kind !== 'application-audio' && !(source.kind === 'media' && source.mediaKind === 'audio');
}
