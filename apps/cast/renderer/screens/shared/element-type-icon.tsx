import { Cube, FilmStrip, Image, Square } from '@phosphor-icons/react';
import { TextT } from '@lumacast/ui';
import type { SlideElement } from '@lumacast/composition';

export function ElementTypeIcon({ type }: { type: SlideElement['type'] }) {
  const className = 'size-icon-sm text-tertiary';
  if (type === 'text') return <TextT className={className} />;
  if (type === 'shape') return <Square className={className} />;
  if (type === 'image') return <Image className={className} />;
  if (type === 'video') return <FilmStrip className={className} />;
  return <Cube className={className} />;
}
