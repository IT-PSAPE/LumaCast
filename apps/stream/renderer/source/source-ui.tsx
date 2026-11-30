import { FileAudio, FileVideo, Globe, Headphones, Image as ImageIcon, Images, Layout, Microphone, Monitor, PresentationChart, AppWindow, StackSimple, TextT, Webcam } from '@phosphor-icons/react';
import type { MediaKind, SourceKind, StreamSource } from '../../shared/desktop-api';

/** Icon shown for a source of the given kind in the sources dock, mixer, and source properties panel. */
export function sourceIcon(kind: SourceKind, mediaKind?: MediaKind) {
  if (kind === 'display') return <Monitor className="size-icon-sm" />;
  if (kind === 'window') return <AppWindow className="size-icon-sm" />;
  if (kind === 'camera') return <Webcam className="size-icon-sm" />;
  if (kind === 'microphone') return <Microphone className="size-icon-sm" />;
  if (kind === 'desktop-audio' || kind === 'application-audio') return <Headphones className="size-icon-sm" />;
  if (kind === 'image') return <ImageIcon className="size-icon-sm" />;
  if (kind === 'slideshow') return <Images className="size-icon-sm" />;
  if (kind === 'presentation') return <PresentationChart className="size-icon-sm" />;
  if (kind === 'media') return mediaKind === 'audio' ? <FileAudio className="size-icon-sm" /> : <FileVideo className="size-icon-sm" />;
  if (kind === 'browser' || kind === 'ndi') return <Globe className="size-icon-sm" />;
  if (kind === 'text') return <TextT className="size-icon-sm" />;
  if (kind === 'scene') return <Layout className="size-icon-sm" />;
  return <StackSimple className="size-icon-sm" />;
}

export function supportsSourceTransform(source: StreamSource): boolean {
  return source.kind !== 'microphone' && source.kind !== 'desktop-audio' && source.kind !== 'application-audio' && !(source.kind === 'media' && source.mediaKind === 'audio');
}
