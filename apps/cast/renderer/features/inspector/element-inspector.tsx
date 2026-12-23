import type { ReactNode } from 'react';
import { Cube, FilmStrip, Image, Square } from '@phosphor-icons/react';
import type { SlideElement } from '@lumacast/composition';
import { InspectorHeading, TextT } from '@lumacast/ui';
import { useElements } from '../../contexts/canvas/canvas-context';
import { BindingInspector, type TextLinkSurface } from './binding-inspector';
import { MultiSelectionInspector } from './multi-selection-inspector';
import { AppearanceSection, ImageMediaSection, ShapeStyleSections, TransformSection } from './shape-element-inspector';
import { TextContentSection, TextStyleSections } from './text-element-inspector';
import { useShapeInspector } from './use-shape-inspector';
import { VideoMediaSection, VideoPlaybackSection, VideoPreviewSection } from './video-element-inspector';

const ELEMENT_KINDS: Record<SlideElement['type'], { label: string; icon: ReactNode }> = {
  text: { label: 'Text', icon: <TextT /> },
  shape: { label: 'Shape', icon: <Square /> },
  image: { label: 'Image', icon: <Image /> },
  video: { label: 'Video', icon: <FilmStrip /> },
  group: { label: 'Group', icon: <Cube /> },
};

interface ElementInspectorProps {
  /** Adds the Text link section after Text, for the editors whose text can show a live value. */
  textLink?: TextLinkSurface;
  /** What the panel shows while nothing is selected on the canvas. */
  children: ReactNode;
}

/** Everything the property panel shows for what is selected on the canvas, as one list of sections. */
export function ElementInspector({ textLink, children }: ElementInspectorProps) {
  const { selectedElement, selectedElementIds } = useElements();
  if (selectedElementIds.length > 1) return <MultiSelectionInspector />;
  if (!selectedElement) return <>{children}</>;
  return <SingleElementInspector element={selectedElement} textLink={textLink} />;
}

function SingleElementInspector({ element, textLink }: { element: SlideElement; textLink?: TextLinkSurface }) {
  const shape = useShapeInspector();
  if (!shape) return null;

  const kind = ELEMENT_KINDS[element.type];
  const name = element.payload.name?.trim();

  return (
    <>
      <InspectorHeading icon={kind.icon} name={name || kind.label} type={name ? kind.label : undefined} />
      {element.type === 'video' && <VideoPreviewSection />}
      <TransformSection shape={shape} />
      <AppearanceSection shape={shape} />
      {element.type === 'text' && (
        <>
          <TextContentSection />
          {textLink && <BindingInspector surface={textLink} />}
          <TextStyleSections />
        </>
      )}
      {element.type === 'image' && <ImageMediaSection shape={shape} />}
      {element.type === 'video' && <VideoMediaSection />}
      <ShapeStyleSections shape={shape} />
      {element.type === 'video' && <VideoPlaybackSection />}
    </>
  );
}
