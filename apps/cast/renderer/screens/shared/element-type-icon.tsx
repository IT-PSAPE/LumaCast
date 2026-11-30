import { Cube, FilmStrip, Image, Square, TextT } from '@phosphor-icons/react';
import type { SlideElement } from '@lumacast/composition';

export function ElementTypeIcon({ type }: { type: SlideElement['type'] }) {
  const className = 'size-icon-xs text-tertiary';
  if (type === 'text') return <TextT className={className} />;
  if (type === 'shape') return <Square className={className} />;
  if (type === 'image') return <Image className={className} />;
  if (type === 'video') return <FilmStrip className={className} />;
  return <Cube className={className} />;
}
